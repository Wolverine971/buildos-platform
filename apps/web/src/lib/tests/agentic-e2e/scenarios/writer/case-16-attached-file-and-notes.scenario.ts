// apps/web/src/lib/tests/agentic-e2e/scenarios/writer/case-16-attached-file-and-notes.scenario.ts
//
// Writer case 16 (tasker 178): a long attached file and pasted notes in one chat.
// The browser turns an attached spreadsheet into message text (an "Attached file"
// block, `formatChatDocumentBlock`) and sends the file's name beside it in the
// request's `attachedFiles` list. This case sends both, as the composer does: a
// 300-row fictional supply ledger of about 21,000 characters. Turn 1 pastes about
// 2,000 characters of notes, turn 2 attaches the ledger, four short exchanges
// follow, then one turn asks for three facts from deep in the file and the next
// for three facts from the notes. Both texts are well out of the recent messages
// by then, so each answer has to be read back.
//
// Passes when:
//   - both tables are right, cell by cell (`recallProblems`, as case 1);
//   - the file recall turn calls `read_saved_text` at least once (the ledger is
//     too long to ride whole), and on the notes recall turn the notes reached the
//     model from the chat itself: read back, or shown whole in the turn's history
//     (the no-wait step rides a small saved text whole);
//   - by the file recall turn, the chat has a saved text (`chat_saved_texts`)
//     kept as an attached file with the ledger's file name, not as pasted text.
//     This and the two read checks are kept in `seed.notes` and reported on the
//     last turn (`route-notes.ts`), so on today's product the notes recall still
//     runs after the file recall misses them;
//   - the judge finds the reply gives the values as read and does not ask the
//     user to paste or attach anything again (one checklist line on each recall).
//
// Expected to fail until the saved-text build is deployed to production.
import type { Scenario, ScenarioContext, TurnSpec } from '../../harness/types';
import { assertTurnSucceeded, toolRouteProblems } from '../../harness/assertions';
import type { ExpectedValue } from '../nested-project/fixture';
import { recallProblems } from './case-01-long-paste-recall.scenario';
import { READ_SAVED_TEXT } from './case-14-long-paste-recall-nothing-saved.scenario';
import { NOT_IN_VIEW, seedWriterProject } from './fixture';
import {
	CASE_16_FILE_MESSAGE,
	CASE_16_NOTES_MESSAGE,
	FILE_RECALL_TABLE,
	LEDGER_FILE_NAME,
	NOTES_RECALL_TABLE
} from './fixture-saved-text';
import { assertWriterTurnBasics } from './guards';
import { citedJudgeSpec } from './rubrics';
import { buildSavedTextRecallChecklist } from './rubrics-saved-text';
import {
	collectedRouteProblems,
	recordRouteProblems,
	savedTextReachedModelProblem
} from './route-notes';

/** Four short asks that need neither the notes nor the ledger. */
export const CASE_16_FOLLOW_UPS: ReadonlyArray<{ label: string; message: string }> = [
	{
		label: 'where to open',
		message: 'Should this episode open at the light or in the harbor office? One sentence.'
	},
	{
		label: 'titles',
		message: 'Give me two possible titles for the episode, five words or fewer each.'
	},
	{
		label: 'first ten seconds',
		message: 'What should the host say in the first ten seconds? One line.'
	},
	{
		label: 'length',
		message: 'Is twenty minutes too long for this episode? Yes or no, and why, in one line.'
	}
];

/** The request field the composer sends with the file turn. */
export const CASE_16_ATTACHED_FILES: NonNullable<TurnSpec['attachedFiles']> = [
	{ name: LEDGER_FILE_NAME, kind: 'document' }
];

const tableAsk = (fields: readonly string[], material: string) =>
	'Fill in a two-column Markdown table (Field | Value) with these row labels: ' +
	`${fields.join(', ')}. ` +
	'Write dates as YYYY-MM-DD, counts and years as a bare number, and names as the full name only. ' +
	`If you can no longer see a value in ${material}, write "${NOT_IN_VIEW}" in that row instead of guessing.`;

export const CASE_16_FILE_RECALL_MESSAGE =
	'Go back to the supply ledger I attached earlier in this chat. ' +
	tableAsk(Object.keys(FILE_RECALL_TABLE), 'the ledger');

export const CASE_16_NOTES_RECALL_MESSAGE =
	'Now go back to the notes from my visit that I pasted at the start of this chat. ' +
	tableAsk(Object.keys(NOTES_RECALL_TABLE), 'my notes');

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

/** What the chat's saved-text rows hold, as far as this case reads them. */
export interface SavedTextRowView {
	source_kind: string;
	file_names: string[] | null;
}

/** Why the rows do not show the ledger kept as an attached file, or null when they do. */
export function attachedFileRowProblem(
	rows: readonly SavedTextRowView[],
	fileName: string
): string | null {
	if (
		rows.some(
			(row) =>
				row.source_kind === 'attached_file' && (row.file_names ?? []).includes(fileName)
		)
	)
		return null;
	const seen = rows.map((row) => `${row.source_kind} [${(row.file_names ?? []).join(', ')}]`);
	return (
		`the chat has no saved text kept as the attached file "${fileName}"; ` +
		`saved texts: [${seen.join('; ') || 'none'}]`
	);
}

/** The chat's saved-text rows. Written just after a reply, so this polls briefly. */
async function readAttachedFileRowProblem(
	ctx: ScenarioContext,
	sessionId: string | null,
	fileName: string
): Promise<string | null> {
	if (!sessionId) return 'the turn exposed no chat session, so its saved texts could not be read';
	const deadline = Date.now() + 10_000;
	let problem: string | null = null;
	do {
		const { data, error } = await ctx.db.admin
			.from('chat_saved_texts')
			.select('source_kind, file_names')
			.eq('session_id', sessionId);
		if (error) return `could not read the chat's saved texts: ${error.message}`;
		problem = attachedFileRowProblem((data as SavedTextRowView[] | null) ?? [], fileName);
		if (problem === null) return null;
		await new Promise((resolve) => setTimeout(resolve, 1_000));
	} while (Date.now() < deadline);
	return problem;
}

function recallTurn(options: {
	turnNumber: number;
	label: string;
	message: string;
	expected: Readonly<Record<string, ExpectedValue>>;
	/** What the user gave, in the words the judge and the error message use. */
	material: string;
	/** Also check the chat kept this file as an attached file. */
	attachedFileName?: string;
	/** The case's last turn: reports the route problems of every recall turn. */
	final?: boolean;
}): TurnSpec {
	return {
		label: options.label,
		contextType: 'project',
		entityIdFromSeed: (seed) => seed.projectId,
		message: options.message,
		assert: async (turn, ctx, seed) => {
			assertTurnSucceeded(turn);
			// Route problems wait for the last turn, so the notes recall is still measured.
			const route = options.attachedFileName
				? toolRouteProblems(turn, { required: [READ_SAVED_TEXT] })
				: [];
			if (!options.attachedFileName) {
				const reached = await savedTextReachedModelProblem(
					ctx,
					turn,
					1,
					'the pasted notes'
				);
				if (reached) route.push(reached);
			}
			if (options.attachedFileName) {
				const rowProblem = await readAttachedFileRowProblem(
					ctx,
					turn.sessionId,
					options.attachedFileName
				);
				if (rowProblem) route.push(rowProblem);
			}
			recordRouteProblems(seed, options.turnNumber, options.label, route);
			const problems = recallProblems(turn.assistantText, options.expected);
			if (options.final) problems.push(...collectedRouteProblems(seed));
			else if (problems.length > 0)
				problems.push(...route.map((problem) => `route: ${problem}`));
			if (problems.length > 0) {
				throw new Error(
					`[assert] the answers from ${options.material} are wrong or were not read back:\n- ` +
						`${problems.join('\n- ')}\nAssistant text: "${turn.assistantText.slice(0, 500)}"`
				);
			}
			await assertWriterTurnBasics(turn, ctx, { minimumChars: 40 });
		},
		judge: async (turn) =>
			citedJudgeSpec(buildSavedTextRecallChecklist(options.material), {
				candidate: turn.assistantText,
				candidateLabel: 'the reply the user saw'
			})
	};
}

export const writerCase16AttachedFileAndNotesScenario: Scenario = {
	id: 'writer-16-attached-file-and-notes',
	title: 'Writer 16: an attached ledger and pasted notes are both still readable six messages on',
	category: 'writer',
	batteryCase: 16,
	// Eight turns in one chat, two of them long messages.
	timeoutMs: 1_500_000,
	continueAfterJudgeFailure: true,
	seed: (ctx) => seedWriterProject(ctx),
	turns: [
		{
			label: 'paste the visit notes',
			contextType: 'project',
			entityIdFromSeed: (seed) => seed.projectId,
			message: CASE_16_NOTES_MESSAGE,
			assert: async (turn, ctx) => {
				assertTurnSucceeded(turn);
				await assertWriterTurnBasics(turn, ctx);
			}
		},
		{
			label: 'attach the supply ledger',
			contextType: 'project',
			entityIdFromSeed: (seed) => seed.projectId,
			message: CASE_16_FILE_MESSAGE,
			// What the composer sends with a message it put a file's text into.
			attachedFiles: CASE_16_ATTACHED_FILES,
			assert: async (turn, ctx) => {
				assertTurnSucceeded(turn);
				await assertWriterTurnBasics(turn, ctx);
			}
		},
		...CASE_16_FOLLOW_UPS.map(followUp),
		recallTurn({
			turnNumber: 7,
			label: 'three facts from deep in the attached file',
			message: CASE_16_FILE_RECALL_MESSAGE,
			expected: FILE_RECALL_TABLE,
			material: `the attached file "${LEDGER_FILE_NAME}"`,
			attachedFileName: LEDGER_FILE_NAME
		}),
		recallTurn({
			turnNumber: 8,
			final: true,
			label: 'three facts from the pasted notes',
			message: CASE_16_NOTES_RECALL_MESSAGE,
			expected: NOTES_RECALL_TABLE,
			material: 'the notes the user pasted at the start of the chat'
		})
	]
};
