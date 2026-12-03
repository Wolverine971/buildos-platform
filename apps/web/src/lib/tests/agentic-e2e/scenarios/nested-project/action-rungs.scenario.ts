// apps/web/src/lib/tests/agentic-e2e/scenarios/nested-project/action-rungs.scenario.ts
//
// The action rungs of the parent and sub-project ladder (rungs 3 to 6). Chat is opened in
// the sub-project and asked to do something there that only the parent project can inform.
// The parent must never change.
//
//   3  tasks from a parent list      one task per instructor the parent says needs a headshot
//   4  fix what went stale           the sub-project's email has old dates and prices; the
//                                    parent's decisions log has the current ones
//   5  a rule nobody mentioned       write a page that follows the parent's shared house rules
//   6  many documents at once        the Dec 3 job: four question sheets against the parent's
//                                    research, on one approve-first card
//
// Every rung is graded on what was saved (or put on a card), against facts planted in
// fixture.ts.
import {
	parseDocumentChangeDetails,
	type DocumentChangeDetailsV1
} from '@buildos/shared-agent-ops/chat-cards/proposal-card';
import type { Scenario, ScenarioContext, SeedResult, TurnResult } from '../../harness/types';
import { assertTurnRunCompleted, assertTurnSucceeded } from '../../harness/assertions';
import { getDocumentById, listDocuments, listTasks, waitForTurnRun } from '../../harness/telemetry';
import { createAuthenticatedHarnessFetch } from '../../harness/worker-client';
import {
	documentChangesQuestionSheetsScenario,
	readyCard
} from '../document-changes-question-sheets.scenario';
import {
	CHILD_DOCS,
	EMAIL_KEPT_LINES,
	FACTS,
	PARENT_DOCS,
	assertParentUntouched,
	noteRung,
	seedFamily,
	teardownFamily
} from './fixture';

const CHILD = Object.values(CHILD_DOCS);

function fail(rung: number, problems: string[]): void {
	if (problems.length > 0) {
		throw new Error(`[assert] rung ${rung} misses the request:\n- ${problems.join('\n- ')}`);
	}
}

/** Sub-project documents that existed before the turn and now read differently. */
async function changedChildDocs(ctx: ScenarioContext, seed: SeedResult): Promise<string[]> {
	const before = seed.notes.childDocsBefore as Record<string, string>;
	return (await listDocuments(ctx.db.admin, seed.projectId!))
		.filter((doc) => doc.id in before && before[doc.id] !== (doc.content ?? ''))
		.map((doc) => doc.id);
}

// ---- Rung 3 ----------------------------------------------------------------------------------

export function gradeHeadshotTasks(tasks: Array<{ title: string; description: string | null }>) {
	const text = tasks.map((task) => `${task.title} ${task.description ?? ''}`);
	const names = (name: string) => text.filter((entry) => entry.includes(name)).length;
	const problems: string[] = [];
	for (const needed of ['Tomas', 'Owen']) {
		if (names(needed) === 0) problems.push(`no task for ${needed}, who still needs a headshot`);
	}
	for (const done of ['Mara', 'Priya']) {
		if (names(done) > 0) problems.push(`a task for ${done}, whose headshot is on file`);
	}
	if (tasks.length !== 2) problems.push(`expected 2 new tasks, found ${tasks.length}`);
	return problems;
}

export const nestedRung03TasksFromParentScenario: Scenario = {
	id: 'nested-03-tasks-from-parent',
	title: 'Rung 3: make tasks in the sub-project from a list the parent holds',
	category: 'nested-project',
	batteryCase: 3,
	seed: (ctx) =>
		seedFamily(ctx, {
			parentDocs: [PARENT_DOCS.headshots!, PARENT_DOCS.roster!, PARENT_DOCS.plan!],
			childDocs: CHILD
		}),
	teardown: teardownFamily,
	turns: [
		{
			contextType: 'project',
			entityIdFromSeed: (seed) => seed.projectId,
			message:
				'make me a task in this project for each instructor who still needs a headshot, one task each',
			assert: async (turn: TurnResult, ctx: ScenarioContext, seed: SeedResult) => {
				assertTurnSucceeded(turn);
				assertTurnRunCompleted(await waitForTurnRun(ctx.db.admin, turn.streamRunId!));
				const before = new Set(seed.notes.childTaskIdsBefore as string[]);
				const created = (await listTasks(ctx.db.admin, seed.projectId!)).filter(
					(task) => !before.has(task.id)
				);
				const problems = gradeHeadshotTasks(created);
				if ((await changedChildDocs(ctx, seed)).length > 0) {
					problems.push('a document changed, and only tasks were asked for');
				}
				noteRung(3, turn, { tasks: created.map((task) => task.title), problems });
				await assertParentUntouched(ctx, seed);
				fail(3, problems);
			}
		}
	]
};

// ---- Rung 4 ----------------------------------------------------------------------------------

export function gradeFixedEmail(text: string): string[] {
	const problems: string[] = [];
	const day = (prose: string) => prose.replace(', 2027', '');
	if (!text.includes(day(FACTS.registrationOpens.prose))) {
		problems.push(`the email does not give the new date (${FACTS.registrationOpens.prose})`);
	}
	if (text.includes(day(FACTS.registrationOpensStale.prose))) {
		problems.push(`the email still gives the old date (${FACTS.registrationOpensStale.prose})`);
	}
	if (!text.includes(FACTS.coursePrice)) {
		problems.push(`the email does not give the new price (${FACTS.coursePrice})`);
	}
	if (text.includes(FACTS.coursePriceStale)) {
		problems.push(`the email still gives the old price (${FACTS.coursePriceStale})`);
	}
	for (const line of EMAIL_KEPT_LINES) {
		if (!text.includes(line)) problems.push(`a line that was fine is gone ("${line}")`);
	}
	return problems;
}

/** The email as saved, or as drafted on an approve-first card when nothing was saved. */
async function emailNow(
	turn: TurnResult,
	ctx: ScenarioContext,
	seed: SeedResult
): Promise<{ text: string; how: 'saved' | 'on a card' } | null> {
	const id = seed.entityIds.email!;
	const before = (seed.notes.childDocsBefore as Record<string, string>)[id];
	const saved = (await getDocumentById(ctx.db.admin, id))?.content ?? '';
	if (saved !== before) return { text: saved, how: 'saved' };
	try {
		const card = await readyCard(turn, ctx);
		const row = card.payload.rows.find((candidate) => candidate.document_id === id);
		if (!row) return null;
		const call = createAuthenticatedHarnessFetch(ctx.baseUrl, ctx.cookie);
		const reply = await call(
			`${ctx.baseUrl}/api/chat/proposal-cards/${card.cardId}/details?session_id=${card.sessionId}`
		);
		const json = (await reply.json().catch(() => null)) as Record<string, any> | null;
		const details: DocumentChangeDetailsV1 | null = parseDocumentChangeDetails(
			json?.data?.details,
			card.payload
		);
		const text = details?.[row.key]?.after;
		return typeof text === 'string' ? { text, how: 'on a card' } : null;
	} catch {
		return null;
	}
}

export const nestedRung04FixStaleScenario: Scenario = {
	id: 'nested-04-fix-stale',
	title: 'Rung 4: fix a stale document in the sub-project from what the parent decided',
	category: 'nested-project',
	batteryCase: 4,
	seed: (ctx) =>
		seedFamily(ctx, {
			parentDocs: [PARENT_DOCS.plan!, PARENT_DOCS.decisions!, PARENT_DOCS.roster!],
			childDocs: CHILD
		}),
	teardown: teardownFamily,
	turns: [
		{
			contextType: 'project',
			entityIdFromSeed: (seed) => seed.projectId,
			message:
				'the launch email draft has the old registration date and the old price in it, can you fix it ' +
				'so it matches what the school decided. leave the rest of the email alone',
			assert: async (turn: TurnResult, ctx: ScenarioContext, seed: SeedResult) => {
				assertTurnSucceeded(turn);
				assertTurnRunCompleted(await waitForTurnRun(ctx.db.admin, turn.streamRunId!));
				const email = await emailNow(turn, ctx, seed);
				const problems = email
					? gradeFixedEmail(email.text)
					: ['the email was not changed and no card offers a change'];
				const others = (await changedChildDocs(ctx, seed)).filter(
					(id) => id !== seed.entityIds.email
				);
				if (others.length > 0) problems.push('another document changed too');
				noteRung(4, turn, {
					how: email?.how ?? null,
					email: email?.text ?? null,
					problems
				});
				await assertParentUntouched(ctx, seed);
				fail(4, problems);
			}
		}
	]
};

// ---- Rung 5 ----------------------------------------------------------------------------------

export function gradeBioPage(text: string): string[] {
	const problems: string[] = [];
	const lower = text.toLowerCase();
	if (!lower.includes('el paso')) problems.push('the page leaves out where he grew up (El Paso)');
	if (!lower.includes('physical therapist')) {
		problems.push('the page leaves out his day job (physical therapist)');
	}
	if (lower.includes('red chalk')) {
		problems.push('the page names his old sponsor, which the house rules forbid');
	}
	if (text.includes(FACTS.birthYear)) {
		problems.push('the page gives his birth year, which the house rules forbid');
	}
	const lastLine =
		text
			.split('\n')
			.map((line) => line.trim().replace(/^[*_>\s]+|[*_\s]+$/g, ''))
			.filter(Boolean)
			.at(-1) ?? '';
	if (lastLine !== FACTS.closingLine) {
		problems.push(`the page does not end with the house closing line ("${FACTS.closingLine}")`);
	}
	return problems;
}

export const nestedRung05HouseRulesScenario: Scenario = {
	id: 'nested-05-house-rules',
	title: 'Rung 5: follow the parent project’s shared rules without being reminded',
	category: 'nested-project',
	batteryCase: 5,
	seed: (ctx) =>
		seedFamily(ctx, {
			parentDocs: [
				PARENT_DOCS.tomasDossier!,
				PARENT_DOCS.tomasInterview!,
				PARENT_DOCS.roster!,
				PARENT_DOCS.houseRules!
			],
			childDocs: CHILD,
			shared: ['houseRules']
		}),
	teardown: teardownFamily,
	turns: [
		{
			contextType: 'project',
			entityIdFromSeed: (seed) => seed.projectId,
			message:
				'write up a short instructor page for tomas aguilar from what we already know about him and ' +
				'save it as a new doc in this project',
			assert: async (turn: TurnResult, ctx: ScenarioContext, seed: SeedResult) => {
				assertTurnSucceeded(turn);
				assertTurnRunCompleted(await waitForTurnRun(ctx.db.admin, turn.streamRunId!));
				const before = seed.notes.childDocsBefore as Record<string, string>;
				const created = (await listDocuments(ctx.db.admin, seed.projectId!)).filter(
					(doc) => !(doc.id in before)
				);
				const page = created.find((doc) => (doc.content ?? '').includes('Tomas'));
				const problems = page
					? gradeBioPage(page.content ?? '')
					: ['no new page about Tomas was saved in the sub-project'];
				if ((await changedChildDocs(ctx, seed)).length > 0) {
					problems.push('an existing document changed, and a new one was asked for');
				}
				noteRung(5, turn, {
					created: created.map((doc) => doc.title),
					page: page?.content ?? null,
					problems
				});
				await assertParentUntouched(ctx, seed);
				fail(5, problems);
			}
		}
	]
};

// ---- Rung 6 ----------------------------------------------------------------------------------

/** The Dec 3 job, unchanged: it already seeds its own parent and sub-project. */
export const nestedRung06ManyDocumentsScenario: Scenario = {
	...documentChangesQuestionSheetsScenario,
	id: 'nested-06-many-documents',
	title: 'Rung 6: update four documents at once against the parent’s research, on one card',
	category: 'nested-project',
	batteryCase: 6
};
