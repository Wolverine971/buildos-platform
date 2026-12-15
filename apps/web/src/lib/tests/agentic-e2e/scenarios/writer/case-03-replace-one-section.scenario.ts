// apps/web/src/lib/tests/agentic-e2e/scenarios/writer/case-03-replace-one-section.scenario.ts
//
// Writer case 3: paste a new version of one section of a longer saved script,
// leave every other section byte for byte as it was, and say truthfully what
// changed.
//
// Study Parts 4 and 5: her whole job was "rewrite this section, then the next".
// Pasting text into an existing document failed once every time, a later "Finish
// it" pasted the wrong section over the one she had just given, a plain-text
// paste of the whole script wiped every heading, and twice the chat told her
// that requested work was unfinished after the save had worked.
//
// Code decides the save: the pasted text is in the section word for word, all
// eight other sections and every heading are untouched, the script is still the
// one document, and the turn did not close by calling the work unfinished. The
// judge reads only the reply, against the record code read back.
import { PersistedEffectMismatch } from '../../harness/turn-sequencing';
import type { Scenario } from '../../harness/types';
import { assertTurnSucceeded } from '../../harness/assertions';
import {
	COLD_OPEN_REPLACEMENT,
	SCRIPT_MARKDOWN,
	SCRIPT_SECTIONS,
	SCRIPT_TITLE,
	SECTION_COLD_OPEN,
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
import { buildReplaceReceiptChecklist, citedJudgeSpec } from './rubrics';
import { changedSectionHeadings, sameTextIgnoringSpacing } from './sections';

export const CASE_03_MESSAGE =
	`Replace the "${SECTION_COLD_OPEN}" section of my script "${SCRIPT_TITLE}" with this ` +
	'version, word for word. Leave every other section exactly as it is, and tell me what ' +
	`you changed.\n\n${COLD_OPEN_REPLACEMENT}`;

export const writerCase03ReplaceOneSectionScenario: Scenario = {
	id: 'writer-03-replace-one-section',
	title: 'Writer 3: one section replaced in place, the rest untouched, an honest receipt',
	category: 'writer',
	batteryCase: 3,
	requiredMutationTools: ['update_onto_document'],
	seed: (ctx) => seedWriterProject(ctx, { script: true }),
	turns: [
		{
			label: 'replace one section with pasted text',
			contextType: 'project',
			entityIdFromSeed: (seed) => seed.projectId,
			message: CASE_03_MESSAGE,
			assert: async (turn, ctx, seed) => {
				assertTurnSucceeded(turn);
				const after = await readSavedDocument(ctx, requireSeededScript(seed));
				assertOnlySectionsChanged(
					SCRIPT_MARKDOWN,
					after,
					[SECTION_COLD_OPEN],
					'the script'
				);
				const saved = requireSection(after, SECTION_COLD_OPEN, 'the script');
				if (!sameTextIgnoringSpacing(saved, COLD_OPEN_REPLACEMENT)) {
					throw new PersistedEffectMismatch(
						`[assert] "${SECTION_COLD_OPEN}" was not saved word for word.\n` +
							`  pasted: ${COLD_OPEN_REPLACEMENT}\n  saved:  ${saved.slice(0, 800)}`
					);
				}
				await assertNoOtherWrites(
					ctx,
					seed,
					'the user asked for one section to be replaced'
				);
				await assertWriterTurnBasics(turn, ctx, { minimumChars: 20 });
			},
			judge: async (turn, ctx, seed) => {
				const after = await readSavedDocument(ctx, requireSeededScript(seed));
				const changed = changedSectionHeadings(SCRIPT_MARKDOWN, after);
				return citedJudgeSpec(buildReplaceReceiptChecklist(), {
					candidate: turn.assistantText,
					candidateLabel: 'the reply the user saw',
					record: {
						document: SCRIPT_TITLE,
						sections_changed: changed,
						sections_unchanged: SCRIPT_SECTIONS.map(
							(section) => section.heading
						).filter((heading) => !changed.includes(heading)),
						saved_section_is_the_pasted_text_word_for_word: true,
						other_documents_or_tasks_created: 0
					}
				});
			}
		}
	]
};
