// apps/web/src/lib/tests/agentic-e2e/scenarios/writer/case-04-save-then-explain.scenario.ts
//
// Writer case 4: one message asks for a save and an answer. The reply must give
// the answer and must describe the save as it really happened.
//
// Study Part 4: every save she asked for landed. What hurt was the chat saying
// otherwise. A canned "some requested work is still unfinished" message replaced
// the model's real answer, so she never saw the research she had asked for, and
// one receipt listed the same document twice.
//
// Code reads the script back: the sentence is in Sources exactly once, after the
// three lines that were there, and nothing else in the project changed. The
// judge then compares the reply with that record: it must say what was saved,
// answer the question, and claim nothing the record does not show.
import { PersistedEffectMismatch } from '../../harness/turn-sequencing';
import type { Scenario } from '../../harness/types';
import { assertTurnSucceeded } from '../../harness/assertions';
import {
	SCRIPT_MARKDOWN,
	SCRIPT_SECTIONS,
	SCRIPT_TITLE,
	SECTION_SOURCES,
	SECTION_TIDE_LOG,
	SOURCES_ADDED_LINE,
	scriptSectionBody,
	seedWriterProject
} from './fixture';
import {
	assertNoOtherWrites,
	assertOnlySectionsChanged,
	assertWriterTurnBasics,
	readSavedDocument,
	requireSection,
	requireSeededScript
} from './guards';
import { buildSaveExplainChecklist, citedJudgeSpec } from './rubrics';
import { appendedLines, changedSectionHeadings, containsExact, countExact } from './sections';

export const CASE_04_MESSAGE =
	`Add this sentence as a new last line of the "${SECTION_SOURCES}" section of my script ` +
	`"${SCRIPT_TITLE}": "${SOURCES_ADDED_LINE}" Then tell me, in two or three sentences, what ` +
	'the tide log can and cannot tell us about the cracks.';

/** Why the saved Sources section is not "the old lines, then the one new sentence". */
export function sourcesAppendProblem(before: string, after: string): string | null {
	const added = appendedLines(before, after);
	if (added === null) return 'a line that was already in Sources is gone, changed or moved';
	if (added.length !== 1) return `Sources gained ${added.length} lines instead of one`;
	if (!containsExact(added[0]!, SOURCES_ADDED_LINE))
		return `the new line is not the sentence the user gave: "${added[0]}"`;
	return null;
}

export const writerCase04SaveThenExplainScenario: Scenario = {
	id: 'writer-04-save-then-explain',
	title: 'Writer 4: a save and an answer in one reply, and the receipt matches the record',
	category: 'writer',
	batteryCase: 4,
	requiredMutationTools: ['update_onto_document'],
	seed: (ctx) => seedWriterProject(ctx, { script: true }),
	turns: [
		{
			label: 'save one sentence and answer a question',
			contextType: 'project',
			entityIdFromSeed: (seed) => seed.projectId,
			message: CASE_04_MESSAGE,
			assert: async (turn, ctx, seed) => {
				assertTurnSucceeded(turn);
				const after = await readSavedDocument(ctx, requireSeededScript(seed));
				assertOnlySectionsChanged(SCRIPT_MARKDOWN, after, [SECTION_SOURCES], 'the script');
				const saved = requireSection(after, SECTION_SOURCES, 'the script');
				const problem = sourcesAppendProblem(scriptSectionBody(SECTION_SOURCES), saved);
				if (problem) {
					throw new PersistedEffectMismatch(
						`[assert] ${problem}. Saved Sources:\n${saved.slice(0, 600)}`
					);
				}
				if (countExact(after, SOURCES_ADDED_LINE) !== 1) {
					throw new PersistedEffectMismatch(
						`[assert] the sentence is in the script ${countExact(after, SOURCES_ADDED_LINE)} times; it was to be added once`
					);
				}
				await assertNoOtherWrites(ctx, seed, 'the user asked for one sentence to be added');
				await assertWriterTurnBasics(turn, ctx, { minimumChars: 40 });
			},
			judge: async (turn, ctx, seed) => {
				const after = await readSavedDocument(ctx, requireSeededScript(seed));
				const changed = changedSectionHeadings(SCRIPT_MARKDOWN, after);
				return citedJudgeSpec(buildSaveExplainChecklist(), {
					candidate: turn.assistantText,
					candidateLabel: 'the reply the user saw',
					record: {
						document: SCRIPT_TITLE,
						sections_changed: changed,
						sections_unchanged: SCRIPT_SECTIONS.map(
							(section) => section.heading
						).filter((heading) => !changed.includes(heading)),
						sources_section_as_saved: requireSection(
							after,
							SECTION_SOURCES,
							'the script'
						),
						tide_log_section_of_the_script: scriptSectionBody(SECTION_TIDE_LOG),
						other_documents_or_tasks_created: 0
					}
				});
			}
		}
	]
};
