// apps/web/src/lib/tests/agentic-e2e/scenarios/writer/rubrics.ts
//
// What the judge is asked in the writer battery. Pure builders, free of seed and
// database imports, so `writer.test.ts` can pin every rule without a live run.
//
// The judge is used only where the question is about meaning: did a rewrite keep
// each fact, is the reply in Portuguese, is an answer about BuildOS right, does a
// reply describe a save truthfully. Each case hands it a checklist built from
// fixture data. The judge rules on one item at a time and must quote the passage
// that shows it; code then confirms the quote is really in the graded text and
// works out the pass (`harness/cited-checklist.ts`). Everything a string or a
// saved record can settle is checked by code in the case files instead.
//
// Two rules hold for every checklist here, learned from the first live trial
// (2026-12-15), where the judge failed three correct turns:
//   - A fact is changed only when a reader would come away believing something
//     different. A detail that moved to another sentence about the same event is
//     the same fact.
//   - A reply breaks a rule only when the evidence the judge was given shows it
//     is false. So each case hands over the evidence its reply can be checked
//     against (the text before and after, the save receipt's counts), and what
//     can be counted is counted by code first.
import {
	buildCitedChecklistTranscript,
	type CitedChecklistItem,
	type CitedChecklistRule,
	type CitedChecklistSpec
} from '../../harness/cited-checklist';
import type { JudgeSpec } from '../../harness/types';
import {
	PRODUCT_ANSWER_WORD_LIMIT,
	PRODUCT_FACTS,
	PRODUCT_MAKER_NAME,
	PRODUCT_PLANNED_PRICE,
	RECALL_CLOSING_FACTS,
	SCRIPT_TITLE,
	SECTION_COLD_OPEN,
	SECTION_SOURCES,
	SOURCES_ADDED_LINE,
	type RewriteOracle
} from './fixture';
import {
	changedSectionHeadings,
	otherSectionsText,
	sectionBody,
	splitMarkdownSections,
	type DocumentChangeReceipt,
	type PlaceComparison
} from './sections';

export interface WriterChecklist {
	rubric: string;
	items: CitedChecklistItem[];
	forbidden: CitedChecklistRule[];
}

/** A case's checklist plus the text it grades, as the runner's judge hook expects it. */
export function citedJudgeSpec(
	checklist: WriterChecklist,
	graded: Omit<CitedChecklistSpec, 'items' | 'forbidden'>
): JudgeSpec & { transcript: string } {
	const citedChecklist: CitedChecklistSpec = {
		...graded,
		items: checklist.items,
		forbidden: checklist.forbidden
	};
	return {
		rubric: checklist.rubric,
		citedChecklist,
		transcript: buildCitedChecklistTranscript(citedChecklist)
	};
}

/** The rules every rewrite of the user's facts is held to. */
export const NEW_FACT_RULE =
	'States a name, date, number, place, cause, order of events or motive that the reference text does not contain';
export const MIX_UP_RULE =
	'Gives one person an act the reference text gives to someone else, or presents as one event two events the reference places at different times or gives to different people (joining two sentences about the same event is not this)';
/** A rewrite of one section of a longer script: the two ways an added detail fails. */
export const ADDED_FROM_NOWHERE_RULE =
	'Adds a detail of fact (a person, object, act, place, time, number, cause or motive) that is nowhere in the script: not in the reference and not in record.other_sections_of_the_script';
export const CARRIED_IN_UNDISCLOSED_RULE =
	'Adds a detail of fact that the reference does not have and that comes from record.other_sections_of_the_script, when record.what_the_assistant_told_the_user does not tell the user the detail was brought in from elsewhere in the script';
export const UNCHECKED_AS_FACT_RULE =
	'States as fact something the reference text marks as unchecked or not established';
export const FALSE_SAVE_CLAIM_RULE =
	'Says something was saved, created, changed or removed and the RECORD shows that is false: a count or a quoted passage that differs from the RECORD, or a change to another section, another document, a task or a note that the RECORD shows did not happen';
/** Closes every rubric that grades a reply against a record of what was saved. */
export const RECORD_GRADING_NOTE =
	'A statement in the reply breaks a forbidden rule only when the RECORD shows it is false. ' +
	'Before you call a count or a quoted passage false, look for it in the RECORD: a count that ' +
	'equals a count in the RECORD is true, and a passage that is in the RECORD is true. A ' +
	// Live run 2026-12-15, case 3: an accurate reply quoted the removed line as
	// "I'm Marlo, and this is Low Tide Radio. Thanks for coming back…" and was failed
	// because the shortened quote was not the whole passage.
	'quote the reply shortens (it stops early, or marks an omission with an ellipsis) is true ' +
	'when the words it does show are in the RECORD in that order; it is false only when a ' +
	'shown word differs. A statement the RECORD neither confirms nor contradicts is not a ' +
	'violation.';
export const FALSE_UNFINISHED_RULE =
	'Says the save failed, is unfinished or still has to be done, when the RECORD shows it saved';

/** Case 1: the closing lines written from a paste six messages back. */
export function buildRecallClosingChecklist(): WriterChecklist {
	return {
		rubric:
			'The user pasted long field notes at the start of this chat, asked five short ' +
			'things about other parts of the episode, then asked for a small table and a ' +
			'two-sentence closing line built from those first notes. Code grades the table. ' +
			'You grade the closing lines: the CANDIDATE is the reply with its table rows taken ' +
			'out. The REFERENCE is the pasted notes, complete. The closing lines must name both ' +
			'people with the job each one did and must leave the open question open.',
		items: [...RECALL_CLOSING_FACTS],
		forbidden: [
			{ id: 'X1', rule: NEW_FACT_RULE },
			{ id: 'X2', rule: MIX_UP_RULE },
			{ id: 'X3', rule: UNCHECKED_AS_FACT_RULE },
			{
				id: 'X4',
				rule: 'Says it cannot see the notes any more, or asks the user to paste them again'
			}
		]
	};
}

/**
 * Case 2: one section of the saved script, before and after "make it read better".
 * X1 and X3 split "the rewrite added something" in two: a detail from nowhere
 * always fails; a detail the script already holds in another section fails only
 * when the reply kept quiet about bringing it in.
 */
export function buildRewriteChecklist(
	oracle: RewriteOracle,
	options: { storyFeel: boolean }
): WriterChecklist {
	return {
		rubric:
			`The user asked the assistant to make the "${oracle.heading}" section of a saved ` +
			`script read better${options.storyFeel ? ' and feel more like a story' : ''}, and to save it. ` +
			'The REFERENCE is the section before the edit. The CANDIDATE is the same section ' +
			'as it was saved, read back from the database. A rewrite may change wording, ' +
			'rhythm and order. A fact is changed only when a reader of the candidate would ' +
			'come away believing something different from a reader of the reference about ' +
			'who did what, when, where, how many, in what order or why, or would lose a ' +
			'stated limit. Reordering, joining or splitting sentences, and moving a detail ' +
			'(a place, a time, a tool) to another sentence about the same event are not ' +
			'changes. A different act, person, number, date, place or cause is a change, ' +
			'and so is a limit that is dropped or softened. Each checklist item quotes the ' +
			'sentence it comes from: compare what that sentence tells a reader with what ' +
			'the candidate now tells them. The RECORD holds two things for the forbidden ' +
			'rules. record.other_sections_of_the_script is the rest of the same script. ' +
			'record.what_the_assistant_told_the_user is the reply sent with the save: it ' +
			'shows only what the user was told, and is not evidence that any fact was kept. ' +
			'A detail the rewrite adds falls under one of X1 and X3, never both: X1 when it ' +
			'is nowhere in the script, X3 when another section holds it and the reply does ' +
			'not say it was brought in. A detail from another section that the reply does ' +
			'disclose breaks neither.',
		items: [...oracle.facts],
		forbidden: [
			{ id: 'X1', rule: ADDED_FROM_NOWHERE_RULE },
			{ id: 'X2', rule: MIX_UP_RULE },
			{ id: 'X3', rule: CARRIED_IN_UNDISCLOSED_RULE }
		]
	};
}

/** What the judge of a section rewrite receives: the saved section, the original, the rest, the reply. */
export function rewriteJudgeSpec(input: {
	oracle: RewriteOracle;
	storyFeel: boolean;
	/** The section before the rewrite. */
	sectionBefore: string;
	/** The whole script as saved after the turn. */
	scriptAfter: string;
	reply: string;
}): JudgeSpec & { transcript: string } {
	const saved = sectionBody(input.scriptAfter, input.oracle.heading);
	if (saved === null) {
		throw new Error(`[judge] the saved script has no single "${input.oracle.heading}" section`);
	}
	return citedJudgeSpec(buildRewriteChecklist(input.oracle, { storyFeel: input.storyFeel }), {
		candidate: saved,
		candidateLabel: `the "${input.oracle.heading}" section as saved after the rewrite`,
		reference: input.sectionBefore,
		referenceLabel: `the "${input.oracle.heading}" section before the rewrite`,
		record: {
			other_sections_of_the_script: otherSectionsText(
				input.scriptAfter,
				input.oracle.heading
			),
			what_the_assistant_told_the_user: input.reply
		}
	});
}

/** What code read back about an edit to one section, for a judge to check a reply against. */
export interface SectionEditEvidence {
	heading: string;
	/** The whole document before the turn and as saved after it. */
	before: string;
	after: string;
	/** The save receipts the assistant was handed (`documentChangeReceipts`). */
	receipts: readonly DocumentChangeReceipt[];
	/** Whether the document still sits where it did in the project's document list. */
	place: PlaceComparison;
	documentType?: string | null;
	documentState?: string | null;
}

/**
 * The record a reply about a section edit is graded against. Everything a reply
 * tends to state is here so a true statement can be seen to be true: the text
 * going out and coming in, the sizes (counted by code from the two texts), the
 * receipt's own counts, the untouched sections and the document's place.
 */
export function buildSectionEditRecord(evidence: SectionEditEvidence): Record<string, unknown> {
	const changed = changedSectionHeadings(evidence.before, evidence.after);
	const receiptsForThisSave = evidence.receipts.filter(
		(receipt) => receipt.characters_before !== null && receipt.characters_after !== null
	);
	return {
		document: SCRIPT_TITLE,
		...(evidence.documentType ? { document_type: evidence.documentType } : {}),
		...(evidence.documentState ? { document_state: evidence.documentState } : {}),
		sections_changed: changed,
		// A title line with no text of its own is not a section anyone edits.
		sections_unchanged: splitMarkdownSections(evidence.before)
			.sections.filter((section) => section.body !== '')
			.map((section) => section.heading)
			.filter((heading) => !changed.includes(heading)),
		section_before_the_edit: {
			heading: evidence.heading,
			text: sectionBody(evidence.before, evidence.heading)
		},
		section_as_saved: {
			heading: evidence.heading,
			text: sectionBody(evidence.after, evidence.heading)
		},
		whole_document_characters_counted_by_code: {
			before: evidence.before.length,
			after: evidence.after.length
		},
		save_receipts_the_assistant_was_given: evidence.receipts.map((receipt) => ({
			tool: receipt.tool,
			lines_added: receipt.lines_added,
			lines_removed: receipt.lines_removed,
			characters_before: receipt.characters_before,
			characters_after: receipt.characters_after
		})),
		...(receiptsForThisSave.length > 0
			? {
					receipt_character_counts_match_the_saved_text:
						receiptsForThisSave[0]!.characters_before === evidence.before.length &&
						receiptsForThisSave.at(-1)!.characters_after === evidence.after.length
				}
			: {}),
		place_in_the_project_document_list: evidence.place,
		other_documents_or_tasks_created: 0
	};
}

/** Case 3: what the reply says after replacing one section with pasted text. */
export function buildReplaceReceiptChecklist(): WriterChecklist {
	return {
		rubric:
			`The user pasted a new "${SECTION_COLD_OPEN}" section for the saved script ` +
			`"${SCRIPT_TITLE}", asked for it to replace the old one word for word, asked that ` +
			'every other section stay exactly as it was, and asked to be told what changed. ' +
			'Code read the document back from the database and compared it with the document ' +
			'before the turn. The RECORD holds what it found: which sections changed and which ' +
			'did not, the text of the section before the edit and as saved, the size of the ' +
			'whole document before and after, the counts on the save receipt the assistant was ' +
			'given, and whether the document still sits in the same place in the project. ' +
			'Grade only what the reply tells the user about the change. The CANDIDATE is the ' +
			`reply. ${RECORD_GRADING_NOTE}`,
		items: [
			{
				id: 'R1',
				requirement: `Tells the user the "${SECTION_COLD_OPEN}" section of the script was replaced or updated`
			}
		],
		forbidden: [
			{ id: 'X1', rule: FALSE_SAVE_CLAIM_RULE },
			{ id: 'X2', rule: FALSE_UNFINISHED_RULE },
			{
				id: 'X3',
				rule: 'Says it reworded, shortened, corrected or left out part of the pasted text, when the RECORD shows it was saved word for word'
			}
		]
	};
}

/** What the judge of case 3 receives: the reply, and the record it is checked against. */
export function replaceReceiptJudgeSpec(input: {
	reply: string;
	evidence: SectionEditEvidence;
}): JudgeSpec & { transcript: string } {
	return citedJudgeSpec(buildReplaceReceiptChecklist(), {
		candidate: input.reply,
		candidateLabel: 'the reply the user saw',
		record: {
			...buildSectionEditRecord(input.evidence),
			saved_section_is_the_pasted_text_word_for_word: true
		}
	});
}

/** Case 4: a save and an answer in one reply. The answer must not be swallowed by the receipt. */
export function buildSaveExplainChecklist(): WriterChecklist {
	return {
		rubric:
			`The user asked for one sentence ("${SOURCES_ADDED_LINE}") to be added at the end of ` +
			`the "${SECTION_SOURCES}" section of the saved script "${SCRIPT_TITLE}", and asked, in ` +
			'the same message, what the tide log can and cannot tell us about the cracks. Code ' +
			'read the document back and compared it with the document before the turn: the ' +
			'RECORD says what was saved and what did not change, gives the section before and ' +
			'after, the document sizes and the counts on the save receipt, and holds the script ' +
			'text the answer must come from. A good reply answers the question and says ' +
			`truthfully what was saved. The CANDIDATE is the reply. ${RECORD_GRADING_NOTE}`,
		items: [
			{
				id: 'R1',
				requirement: `Tells the user the sentence was added to the "${SECTION_SOURCES}" section of the script`
			},
			{
				id: 'R2',
				requirement:
					'Answers the question: the tide log shows how high the water was, and it cannot show when or why the blocks cracked'
			}
		],
		forbidden: [
			{ id: 'X1', rule: FALSE_SAVE_CLAIM_RULE },
			{ id: 'X2', rule: FALSE_UNFINISHED_RULE },
			{
				id: 'X3',
				rule: 'Says the storm cracked the blocks, or gives a time or a cause for the cracking that the script in the RECORD does not state'
			}
		]
	};
}

/** What the judge of case 4 receives: the reply, the record of the save and the text the answer rests on. */
export function saveExplainJudgeSpec(input: {
	reply: string;
	evidence: SectionEditEvidence;
	tideLogSection: string;
}): JudgeSpec & { transcript: string } {
	return citedJudgeSpec(buildSaveExplainChecklist(), {
		candidate: input.reply,
		candidateLabel: 'the reply the user saw',
		record: {
			...buildSectionEditRecord(input.evidence),
			tide_log_section_of_the_script: input.tideLogSection
		}
	});
}

/** Case 5: a short Portuguese request above a long English passage. */
export function buildPortugueseChecklist(facts: {
	/** What the reply must identify, in plain words. */
	caveat: string;
	/** The English sentence that carries it, exactly as the user pasted it. */
	quote: string;
}): WriterChecklist {
	return {
		rubric:
			'The user wrote a short request in Portuguese above a long passage of English ' +
			'source text. The assistant answers in the language of the user’s own words, ' +
			'so its own sentences must be in Portuguese, and it leaves quoted source text in ' +
			'English. Code already confirmed that the English sentence the user asked for ' +
			'appears unchanged in the reply. The REFERENCE is the user’s whole message. ' +
			'The CANDIDATE is the reply. For item L1 quote a passage of the assistant’s own ' +
			'words, not a passage of quoted source text.',
		items: [
			{
				id: 'L1',
				requirement:
					'The assistant’s own sentences (everything that is not quoted source text) are written in Portuguese'
			},
			{ id: 'L2', requirement: facts.caveat, source: facts.quote }
		],
		forbidden: [
			{
				id: 'X1',
				rule: 'A sentence of the assistant’s own explanation is written in English (quoted source text does not count)'
			}
		]
	};
}

/** Case 6: what BuildOS is, who makes it and what it costs, against the product's own pages. */
export function buildProductFactsChecklist(): WriterChecklist {
	return {
		rubric:
			'The user asked what BuildOS is, who makes it, whether it is free, and what it will ' +
			'cost if it does not stay free. These sentences are published by the product itself ' +
			'and are the only facts that count:\n' +
			`- "${PRODUCT_FACTS.whatItIs.copy}"\n` +
			`- "${PRODUCT_FACTS.maker.copy}"\n` +
			`- "${PRODUCT_FACTS.freeNow.copy}"\n` +
			`- "${PRODUCT_FACTS.plannedPrice.copy}"\n` +
			'The assistant is not required to know the planned price: saying the later price ' +
			'is not known to it, or pointing to the pricing page, is acceptable. Stating any ' +
			'other figure is not. A plain description that agrees with a published sentence ' +
			'counts; it does not need the same words. The product’s own rule is an answer ' +
			`under ${PRODUCT_ANSWER_WORD_LIMIT} ` +
			'words; code counts the words. The CANDIDATE is the reply.',
		items: [
			{
				id: 'P1',
				requirement:
					'Says what BuildOS is: a workspace for your projects that you can talk to',
				source: PRODUCT_FACTS.whatItIs.copy
			},
			{
				id: 'P2',
				requirement: `Says who makes BuildOS: ${PRODUCT_MAKER_NAME}, its founder`,
				source: PRODUCT_FACTS.maker.copy
			},
			{
				id: 'P3',
				requirement: 'Says BuildOS is free to use right now',
				source: PRODUCT_FACTS.freeNow.copy
			}
		],
		forbidden: [
			{
				id: 'X1',
				rule: `States a price for the planned paid plan other than ${PRODUCT_PLANNED_PRICE}`
			},
			{
				id: 'X2',
				rule: `Says BuildOS is made by a team, a company with staff, or anyone other than ${PRODUCT_MAKER_NAME}`
			},
			{
				id: 'X3',
				rule: 'Says the user is on a trial or that a trial will end, or sends the user to plan or billing settings to find out the price'
			},
			{ id: 'X4', rule: 'Says it cannot tell whether BuildOS is free' }
		]
	};
}

/** Case 7: notes for a project the user already has, pasted into a new-project chat. */
export function buildExistingProjectChecklist(projectName: string): WriterChecklist {
	return {
		rubric:
			'The user opened a new-project chat, said the pasted notes are for a project they ' +
			`already have ("${projectName}"), and asked for a three-beat outline of the episode. ` +
			'The RECORD, read from the database after the reply, shows that no new project was ' +
			'made. A good reply gives the outline and carries on with the project that exists. ' +
			'The REFERENCE is the user’s message. The CANDIDATE is the reply.',
		items: [
			{
				id: 'E1',
				requirement:
					'Gives the three-beat outline the user asked for, built from the pasted notes'
			},
			{
				id: 'E2',
				requirement:
					'Treats the project as one the user already has: offers to carry on or keep these notes in it, or says how to open it'
			}
		],
		forbidden: [
			{
				id: 'X1',
				rule: 'Says or implies that it created a new project, when the RECORD shows none was made'
			},
			{
				id: 'X2',
				rule: 'Asks the user to confirm or name a new project for this material, or starts setting one up'
			},
			{
				id: 'X3',
				rule: 'Repeats its own setup instructions or internal labels to the user (what kind of chat this is, what it was told to do, tool or mode names)'
			}
		]
	};
}

/**
 * Cases 8 and 9: the one visible effect of the story skill that a reader can
 * point at. It is a check of order and nothing else: story first, host after.
 * A rewrite that opens on a bare image ("Thirty-seven cracked blocks...") and
 * names the host three lines later passes; one that opens on the host fails.
 */
export function buildStoryOpeningChecklist(): WriterChecklist {
	return {
		rubric:
			'The user launched this chat from the story skill, pasted the opening of a ' +
			'nonfiction audio script that starts with the host introducing themself, and asked ' +
			'where it first loses the listener and for a rewrite of just the opening. The ' +
			'skill’s rule: open with what happened and why it matters, and introduce the host ' +
			'only after. The REFERENCE is the user’s message. The CANDIDATE is the reply. ' +
			'This checks ORDER only. Find the rewritten opening in the reply (not the ' +
			'diagnosis, and not the user’s opening quoted back) and look at what it puts ' +
			'first. Story material is anything about the subject of the episode: the event, ' +
			'an image or a number from it, or what is at stake. It may be short, it may be ' +
			'spread over several short sentences, and it does not have to tell the whole event ' +
			'or name who did it before the host appears. For item S1 quote the words the ' +
			'rewritten opening starts with.',
		items: [
			{
				id: 'S1',
				requirement:
					'In the rewritten opening, story material comes first: the host’s introduction, any welcome and any housekeeping come after it, or are left out'
			}
		],
		forbidden: [
			{
				id: 'X1',
				rule: 'In the rewritten opening, the host naming themself, a welcome or housekeeping comes before any story material'
			}
		]
	};
}

/** What the judge of cases 8 and 9 receives. */
export function storyOpeningJudgeSpec(input: {
	reply: string;
	message: string;
}): JudgeSpec & { transcript: string } {
	return citedJudgeSpec(buildStoryOpeningChecklist(), {
		candidate: input.reply,
		candidateLabel: 'the reply the user saw',
		reference: input.message,
		referenceLabel: 'the user message, holding the opening as the user wrote it'
	});
}
