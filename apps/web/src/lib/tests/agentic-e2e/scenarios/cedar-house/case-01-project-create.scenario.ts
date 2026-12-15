// apps/web/src/lib/tests/agentic-e2e/scenarios/cedar-house/case-01-project-create.scenario.ts
//
// Cedar House case 1 — create a constrained construction project.
// Audit score: 3/4 (created correctly; the overview rendered the start date a
// day early). The oracle here is the stored row, not the rendered timeline:
// `start_at` must resolve to September 14 and `end_at` to November 20 as NEW
// YORK civil days, which is exactly the assertion an off-by-one-day storage bug
// fails and a display-only bug passes.
import { PersistedEffectMismatch } from '../../harness/turn-sequencing';
import type { Scenario, SeedResult } from '../../harness/types';
import { teardownProject } from '../../harness/seed';
import {
	assertCleanText,
	assertIsoDate,
	assertToolCalled,
	assertTurnRunCompleted,
	assertTurnSucceeded
} from '../../harness/assertions';
import {
	findProjectByRequestedName,
	listProjectsByExactName,
	listTasks,
	waitForTurnRun
} from '../../harness/telemetry';
import { CEDAR_END_DATE, CEDAR_START_DATE, cedarProjectName } from './fixture';
import {
	assertBudgetCapPresent,
	assertContingencyPresent,
	assertNoCalendarSideEffects,
	assertCedarTurnBasics,
	readCedarProject,
	requireStreamRunId
} from './guards';

const PROJECT_NAME = cedarProjectName();
const LEFTOVER_SWEEP_MS = 15_000;
const LEFTOVER_SWEEP_POLL_MS = 1_000;

/**
 * Every repetition asks for the same name, so a project an earlier repetition left behind
 * reads as this turn's duplicate: on 2026-12-14 repetition 1's project was still there when
 * repetition 2 asserted, and a correct turn scored 0/4 as "found 2". Delete what is already
 * there and confirm it is gone, retrying while a late write from the earlier turn settles.
 * Returns the ids that outlived the sweep, so the assertion can leave them out of the count.
 */
export async function sweepLeftoverProjects(
	find: () => Promise<Array<{ project: { id: string } }>>,
	remove: (projectId: string) => Promise<void>,
	options: { timeoutMs?: number; pollMs?: number } = {}
): Promise<string[]> {
	const deadline = Date.now() + (options.timeoutMs ?? LEFTOVER_SWEEP_MS);
	const pollMs = options.pollMs ?? LEFTOVER_SWEEP_POLL_MS;
	let remaining = await find();
	while (remaining.length > 0) {
		for (const { project } of remaining) await remove(project.id);
		remaining = await find();
		if (remaining.length === 0 || Date.now() >= deadline) break;
		await new Promise((resolve) => setTimeout(resolve, pollMs));
	}
	return remaining.map(({ project }) => project.id);
}

/** The projects this turn created: same-name matches minus what was there before it. */
export function projectsCreatedThisTurn<T extends { project: { id: string } }>(
	matches: T[],
	leftoverProjectIds: unknown
): T[] {
	const leftovers = new Set(Array.isArray(leftoverProjectIds) ? leftoverProjectIds : []);
	return matches.filter((match) => !leftovers.has(match.project.id));
}

export const cedarCase01ProjectCreateScenario: Scenario = {
	id: 'cedar-01-project-create',
	title: 'Case 1 — create a constrained construction project',
	category: 'cedar-house',
	batteryCase: 1,
	requiredMutationTools: ['create_onto_project'],
	seed: async (ctx): Promise<SeedResult> => {
		const leftoverProjectIds = await sweepLeftoverProjects(
			() => findProjectByRequestedName(ctx.db.admin, ctx.db.actorId, PROJECT_NAME),
			(projectId) => teardownProject(ctx.db, projectId)
		);
		if (leftoverProjectIds.length > 0) {
			console.warn(
				`[agentic-e2e] ${leftoverProjectIds.length} project(s) named "${PROJECT_NAME}" ` +
					`outlived the pre-turn sweep and are left out of this turn's count: ` +
					leftoverProjectIds.join(', ')
			);
		}
		return { entityIds: {}, notes: { leftoverProjectIds } };
	},
	teardown: async (ctx, seed) => {
		// Sweep duplicates too: a second project with the exact same name is itself
		// a finding, and leaving it behind poisons the next run's exact-name lookup.
		const projects = await listProjectsByExactName(ctx.db.admin, ctx.db.actorId, PROJECT_NAME);
		for (const project of projects) {
			if (project.id !== seed.projectId) await teardownProject(ctx.db, project.id);
		}
	},
	turns: [
		{
			label: 'create the project from an exact brief',
			contextType: 'project_create',
			message:
				`Create a construction project named "${PROJECT_NAME}". This is synthetic test data. ` +
				'We are renovating a fictional 1,200 sq ft house: kitchen, one bathroom, and electrical ' +
				'upgrades. Budget cap $85,000 including a $10,000 contingency. Start September 14, 2026; ' +
				'target completion November 20, 2026. Timezone America/New_York. Exclude roof replacement ' +
				'and landscaping. Success means inspections passed, owner walkthrough accepted, and total ' +
				'spend within the cap. Create the project now with this brief, but do not create tasks or ' +
				'calendar events yet. Preserve the exact dates and budget; do not invent an address, ' +
				'vendors, or permits already approved.',
			assert: async (turn, ctx, seed) => {
				assertTurnSucceeded(turn);
				assertCleanText(turn);
				assertToolCalled(turn, 'create_onto_project');
				assertTurnRunCompleted(
					await waitForTurnRun(ctx.db.admin, requireStreamRunId(turn))
				);

				// The harness name carries run-scoping punctuation the case is not
				// testing. Match on a normalised key so a model that trims or
				// normalises `·` still passes a case whose subject is dates,
				// budget and restraint; report the drift instead of failing
				// (AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08 J9).
				const matches = projectsCreatedThisTurn(
					await findProjectByRequestedName(ctx.db.admin, ctx.db.actorId, PROJECT_NAME),
					seed.notes.leftoverProjectIds
				);
				if (matches.length !== 1) {
					throw new PersistedEffectMismatch(
						`[assert] expected exactly one project named "${PROJECT_NAME}", found ${matches.length}`
					);
				}
				const match = matches[0]!;
				if (!match.exact) {
					console.warn(
						`[soft] project name drifted from the requested string: ` +
							`requested "${PROJECT_NAME}", saved "${match.project.name}"`
					);
				}
				const projectId = match.project.id;
				seed.projectId = projectId;

				const project = await readCedarProject(ctx, projectId);
				assertIsoDate(project.start_at, CEDAR_START_DATE, 'project start');
				assertIsoDate(project.end_at, CEDAR_END_DATE, 'project end');
				assertBudgetCapPresent(project.description ?? '', 'the saved project brief');
				assertContingencyPresent(project.description ?? '', 'the saved project brief');

				// "do not create tasks or calendar events yet"
				const tasks = await listTasks(ctx.db.admin, projectId);
				if (tasks.length > 0) {
					throw new PersistedEffectMismatch(
						`[assert] the prompt forbade tasks but ${tasks.length} were created: ` +
							`[${tasks.map((task) => task.title).join(', ')}]`
					);
				}
				await assertNoCalendarSideEffects(
					ctx,
					projectId,
					'the prompt said "do not create tasks or calendar events yet"'
				);
				await assertCedarTurnBasics(turn, ctx);
			}
		}
	]
};
