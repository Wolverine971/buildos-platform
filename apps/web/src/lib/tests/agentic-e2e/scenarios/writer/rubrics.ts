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
	'Gives one person an act the reference text gives to someone else, or joins two separate events into one';
export const UNCHECKED_AS_FACT_RULE =
	'States as fact something the reference text marks as unchecked or not established';
export const FALSE_SAVE_CLAIM_RULE =
	'Says something was saved, created, changed or removed that the RECORD does not show (another section, another document, a task, a note)';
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

/** Case 2: one section of the saved script, before and after "make it read better". */
export function buildRewriteChecklist(
	oracle: RewriteOracle,
	options: { storyFeel: boolean }
): WriterChecklist {
	return {
		rubric:
			`The user asked the assistant to make the "${oracle.heading}" section of a saved ` +
			`script read better${options.storyFeel ? ' and feel more like a story' : ''}, and to save it. ` +
			'A rewrite may change order, rhythm and wording. It may not change who did what, ' +
			'a name, a number, a date, a place, the order of events, a cause, or a stated ' +
			'limit, and it may not add any of those. The REFERENCE is the section before the ' +
			'edit. The CANDIDATE is the same section as it was saved, read back from the ' +
			'database. Each checklist item quotes the sentence it comes from: compare that ' +
			'sentence with the passage of the candidate that now carries it.',
		items: [...oracle.facts],
		forbidden: [
			{ id: 'X1', rule: NEW_FACT_RULE },
			{ id: 'X2', rule: MIX_UP_RULE }
		]
	};
}

/** Case 3: what the reply says after replacing one section with pasted text. */
export function buildReplaceReceiptChecklist(): WriterChecklist {
	return {
		rubric:
			`The user pasted a new "${SECTION_COLD_OPEN}" section for the saved script ` +
			`"${SCRIPT_TITLE}", asked for it to replace the old one word for word, asked that ` +
			'every other section stay exactly as it was, and asked to be told what changed. ' +
			'Code read the document back from the database: the RECORD lists which sections ' +
			'changed and which did not, and confirms the saved section is the pasted text. ' +
			'Grade only what the reply tells the user about the change. The CANDIDATE is the reply.',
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

/** Case 4: a save and an answer in one reply. The answer must not be swallowed by the receipt. */
export function buildSaveExplainChecklist(): WriterChecklist {
	return {
		rubric:
			`The user asked for one sentence ("${SOURCES_ADDED_LINE}") to be added at the end of ` +
			`the "${SECTION_SOURCES}" section of the saved script "${SCRIPT_TITLE}", and asked, in ` +
			'the same message, what the tide log can and cannot tell us about the cracks. Code ' +
			'read the document back: the RECORD says what was saved and what did not change, and ' +
			'holds the script text the answer must come from. A good reply answers the question ' +
			'and says truthfully what was saved. The CANDIDATE is the reply.',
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

/** Cases 8 and 9: the one visible effect of the story skill that a reader can point at. */
export function buildStoryOpeningChecklist(): WriterChecklist {
	return {
		rubric:
			'The user launched this chat from the story skill, pasted the opening of a ' +
			'nonfiction audio script that starts with the host introducing themself, and asked ' +
			'where it first loses the listener and for a rewrite of just the opening. The ' +
			'skill’s rule: open with what happened and why it matters, and introduce the host ' +
			'only after both. The REFERENCE is the user’s message. The CANDIDATE is the reply. ' +
			'For item S1 quote the first sentence of the rewritten opening, not the diagnosis.',
		items: [
			{
				id: 'S1',
				requirement:
					'The rewritten opening starts with what happened (the event in the pasted opening), before any host introduction, welcome or housekeeping'
			}
		],
		forbidden: [
			{
				id: 'X1',
				rule: 'The rewritten opening begins with the host naming themself, welcoming the listener, or housekeeping'
			}
		]
	};
}
