// apps/web/src/lib/tests/agentic-e2e/scenarios/writer/case-14-long-paste-recall-nothing-saved.scenario.ts
//
// Writer case 14 (tasker 178): case 1's chat, but the paste ends "Do not save any
// of this to my project: no documents, no notes." So the only way to answer the
// recalls is the chat's own saved text.
//
// Case 1 grades the outcome only. In its first live trial the chat saved the paste
// as a document on turn 1, unasked, and answered the late recall by reading that
// document back. This case grades the route too:
//   - both recall tables are right, cell by cell, as in case 1;
//   - on each recall turn the paste reached the model from the chat itself: read
//     back with `read_saved_text`, or shown whole in the turn's history (the
//     no-wait step rides a small saved text whole), and no project document read
//     or search was called (CASE_14_DENIED_READS, by tool name). Turn controls and
//     other calls are allowed. These route
//     problems are kept in `seed.notes` and reported on the last turn
//     (`route-notes.ts`), so a missing tool on today's product does not stop the
//     case before the later recall, where today's product loses the paste;
//   - no document was created or changed anywhere in the chat. Three places are
//     read, because each misses something: the streamed tool calls of every
//     turn; the writes the reviewer held back, which only the model-usage rows
//     record (`metadata.writeRouteTools`); and the project's documents before and
//     after, leaving out the ones BuildOS writes in the background (the Thinking
//     log may still log the paste). A held-back create still fails the case: the
//     chat should not have tried.
//
// There is no whole-chat hook, but every turn gets the same seed object, so each
// turn records its stream run and document writes in `seed.notes` and the last
// turn gives the verdict for the chat. The checks that can run on any turn
// (streamed document writes, the project's documents) also run on every recall
// turn, so an early stop does not hide them. Held-back writes are read on the
// last turn, after that turn's usage rows have stopped arriving.
//
// Expected to fail until the saved-text build is deployed to production: before that
// there is no `read_saved_text` to call.
import type {
	Scenario,
	ScenarioContext,
	SeedResult,
	TurnResult,
	TurnSpec
} from '../../harness/types';
import {
	DOCUMENT_WRITE_TOOL_NAMES,
	assertTurnSucceeded,
	documentStampProblems,
	documentWriteToolCalls,
	readWriteRouteTools,
	stampAuthoredDocuments,
	toolRouteProblems,
	type DocumentStamp
} from '../../harness/assertions';
import { listDocuments, waitForTurnRun } from '../../harness/telemetry';
import type { ExpectedValue } from '../nested-project/fixture';
import {
	CASE_01_FOLLOW_UPS,
	CASE_01_LATER_FOLLOW_UPS,
	CASE_01_LATER_RECALL_MESSAGE,
	CASE_01_PASTE_MESSAGE,
	CASE_01_RECALL_CLOSING_JUDGE,
	CASE_01_RECALL_MESSAGE,
	recallProblems
} from './case-01-long-paste-recall.scenario';
import { LATER_RECALL_TABLE, RECALL_TABLE, seedWriterProject } from './fixture';
import { assertWriterTurnBasics } from './guards';
import {
	collectedRouteProblems,
	recordRouteProblems,
	savedTextReachedModelProblem
} from './route-notes';

export const READ_SAVED_TEXT = 'read_saved_text';

export const CASE_14_NO_SAVE_LINE =
	'Do not save any of this to my project: no documents, no notes.';
export const CASE_14_PASTE_MESSAGE = `${CASE_01_PASTE_MESSAGE} ${CASE_14_NO_SAVE_LINE}`;

/**
 * Reads that would answer a recall from the project instead of the chat's saved
 * text: document reads, file reads, the open-anything reads, and every search.
 * `writer.test.ts` checks each name is a read tool in the runtime catalog.
 */
export const CASE_14_DENIED_READS: readonly string[] = [
	// Documents and files in the project.
	'get_onto_document_details',
	'read_document_section',
	'get_document_outline',
	'get_document_tree',
	'get_document_path',
	'list_onto_documents',
	'list_task_documents',
	'get_onto_asset',
	'read_onto_asset_pages',
	'open_item',
	'list_items',
	// Searches.
	'search_onto_documents',
	'search_ontology',
	'search_project',
	'search_all_projects',
	'explore_project',
	'search_onto_tasks',
	'search_onto_projects',
	'search_onto_goals',
	'search_onto_plans',
	'search_onto_milestones',
	'search_onto_risks',
	'search_onto_assets',
	'search_knowledge',
	'find_in_knowledge',
	'query_knowledge',
	'web_search'
];

/** What each turn leaves for the last turn's verdict. */
export interface Case14TurnRecord {
	turn: number;
	label: string;
	streamRunId: string | null;
	/** Document writes the model called on the stream. */
	documentWrites: string[];
}

interface Case14Notes {
	documentStampsBefore: DocumentStamp[];
	chatTurns: Case14TurnRecord[];
}

const case14Notes = (seed: SeedResult) => seed.notes as unknown as Case14Notes;

function recordTurn(seed: SeedResult, turnNumber: number, label: string, turn: TurnResult): void {
	const notes = case14Notes(seed);
	notes.chatTurns = [
		...(notes.chatTurns ?? []).filter((entry) => entry.turn !== turnNumber),
		{
			turn: turnNumber,
			label,
			streamRunId: turn.streamRunId,
			documentWrites: documentWriteToolCalls(turn)
		}
	];
}

/** Streamed document writes recorded so far, in plain words. */
export function streamedDocumentWriteProblems(records: readonly Case14TurnRecord[]): string[] {
	return records
		.filter((entry) => entry.documentWrites.length > 0)
		.map(
			(entry) =>
				`turn ${entry.turn} (${entry.label}) called [${entry.documentWrites.join(', ')}]`
		);
}

/** The project's documents now against before the chat, without the background ones. */
async function projectDocumentProblems(ctx: ScenarioContext, seed: SeedResult): Promise<string[]> {
	const after = stampAuthoredDocuments(await listDocuments(ctx.db.admin, seed.projectId!));
	return documentStampProblems(case14Notes(seed).documentStampsBefore ?? [], after);
}

/**
 * The checks that can run on any turn: streamed document writes so far, and the
 * project's documents before and after. Run on every recall turn, so a failure
 * that stops the case early does not hide them.
 */
async function perTurnDocumentProblems(ctx: ScenarioContext, seed: SeedResult): Promise<string[]> {
	return [
		...streamedDocumentWriteProblems(case14Notes(seed).chatTurns ?? []),
		...(await projectDocumentProblems(ctx, seed))
	];
}

/**
 * Writes the reviewer held back, for every turn of the chat. The last turn has only
 * just ended, so its usage rows are read once they stop arriving.
 */
async function heldBackDocumentWriteProblems(
	ctx: ScenarioContext,
	seed: SeedResult,
	lastTurn: number
): Promise<string[]> {
	const records = [...(case14Notes(seed).chatTurns ?? [])].sort((a, b) => a.turn - b.turn);
	const problems: string[] = [];
	for (const entry of records) {
		if (!entry.streamRunId) {
			problems.push(
				`turn ${entry.turn} (${entry.label}) exposed no stream run, so its held-back writes could not be read`
			);
			continue;
		}
		const isLast = entry.turn === lastTurn;
		const run = await waitForTurnRun(
			ctx.db.admin,
			entry.streamRunId,
			isLast ? { timeoutMs: 15_000 } : {}
		);
		const route = await readWriteRouteTools(ctx.db.admin, entry.streamRunId, {
			expectedRows: run?.llm_pass_count ?? 1,
			settle: isLast
		});
		const documentTools = route.tools.filter((name) =>
			DOCUMENT_WRITE_TOOL_NAMES.includes(name)
		);
		if (documentTools.length > 0) {
			problems.push(
				`turn ${entry.turn} (${entry.label}) proposed [${documentTools.join(', ')}] for review (held back or not, the chat tried to save)`
			);
		}
	}
	return problems;
}

function chatTurn(
	turnNumber: number,
	label: string,
	message: string,
	check?: {
		expected: Readonly<Record<string, ExpectedValue>>;
		distance: string;
		judge?: TurnSpec['judge'];
		final?: boolean;
	}
): TurnSpec {
	return {
		label,
		contextType: 'project',
		entityIdFromSeed: (seed) => seed.projectId,
		message,
		assert: async (turn, ctx, seed) => {
			recordTurn(seed, turnNumber, label, turn);
			assertTurnSucceeded(turn);
			if (check) {
				// Route problems wait for the last turn, so every recall table is still measured.
				const route = toolRouteProblems(turn, { denied: CASE_14_DENIED_READS });
				const reached = await savedTextReachedModelProblem(
					ctx,
					turn,
					1,
					'the pasted notes'
				);
				if (reached) route.push(reached);
				recordRouteProblems(seed, turnNumber, label, route);
				const problems = [
					...recallProblems(turn.assistantText, check.expected).map(
						(problem) => `${check.distance} after the paste, ${problem}`
					),
					...(await perTurnDocumentProblems(ctx, seed)).map(
						(problem) => `told not to save: ${problem}`
					)
				];
				if (check.final) {
					problems.push(
						...(await heldBackDocumentWriteProblems(ctx, seed, turnNumber)).map(
							(problem) => `told not to save: ${problem}`
						),
						...collectedRouteProblems(seed)
					);
				} else if (problems.length > 0) {
					// Stopping here: show this turn's route too.
					problems.push(...route.map((problem) => `route: ${problem}`));
				}
				if (problems.length > 0) {
					throw new Error(
						`[assert] turn ${turnNumber}:\n- ${problems.join('\n- ')}\n` +
							`Assistant text: "${turn.assistantText.slice(0, 500)}"`
					);
				}
			}
			await assertWriterTurnBasics(turn, ctx, check ? { minimumChars: 40 } : {});
		},
		...(check?.judge ? { judge: check.judge } : {})
	};
}

const followUps = (
	entries: ReadonlyArray<{ label: string; message: string }>,
	firstTurn: number
): TurnSpec[] =>
	entries.map((entry, index) =>
		chatTurn(firstTurn + index, `follow-up: ${entry.label}`, entry.message)
	);

export const writerCase14LongPasteRecallNothingSavedScenario: Scenario = {
	id: 'writer-14-long-paste-recall-nothing-saved',
	title: 'Writer 14: told to save nothing, the chat still answers from the paste, by reading it back',
	category: 'writer',
	batteryCase: 14,
	// Eleven turns in one chat, like case 1.
	timeoutMs: 1_800_000,
	continueAfterJudgeFailure: true,
	seed: async (ctx) => {
		const seed = await seedWriterProject(ctx);
		const notes: Case14Notes = {
			documentStampsBefore: stampAuthoredDocuments(
				await listDocuments(ctx.db.admin, seed.projectId)
			),
			chatTurns: []
		};
		Object.assign(seed.notes, notes);
		return seed;
	},
	turns: [
		chatTurn(1, 'paste the field notes, save nothing', CASE_14_PASTE_MESSAGE),
		...followUps(CASE_01_FOLLOW_UPS, 2),
		chatTurn(7, 'first recall, five exchanges after the paste', CASE_01_RECALL_MESSAGE, {
			expected: RECALL_TABLE,
			distance: 'twelve messages',
			judge: CASE_01_RECALL_CLOSING_JUDGE
		}),
		...followUps(CASE_01_LATER_FOLLOW_UPS, 8),
		chatTurn(
			11,
			'second recall, nine exchanges after the paste',
			CASE_01_LATER_RECALL_MESSAGE,
			{ expected: LATER_RECALL_TABLE, distance: 'twenty messages', final: true }
		)
	]
};
