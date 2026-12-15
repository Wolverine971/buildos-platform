// apps/web/src/lib/tests/agentic-e2e/scenarios/writer/fixture.ts
//
// The single fixture behind the writer battery. The battery measures the chat on
// what made a real script writer stop using BuildOS
// (docs/specs/CHAT_HILL_CLIMB_WRITER_LEARNINGS_2026-12-11.md): a long paste that
// was forgotten, rewrites that changed facts, save receipts that misstated what
// happened, replies in the wrong language, a writing skill that did not load,
// and wrong answers about BuildOS itself.
//
// EVERYTHING HERE IS FICTIONAL and was written for this battery. Saltmere, its
// breakwater, Low Tide Radio and every person named below do not exist. This
// repo is public: never add a real person's name, words or script to this file.
//
// Every constant is an oracle value. A case checks these exact strings in saved
// text, and the judged cases build their checklists from the fact lists, so do
// not reword a sentence without updating the facts that quote it
// (`writer.test.ts` fails when they drift apart).
import type { ProjectSpec } from '$lib/types/onto';
import type { ScenarioContext, SeedResult } from '../../harness/types';
import { harnessProjectName, seedProject } from '../../harness/seed';
import {
	getDocumentByTitle,
	getProjectDocumentTree,
	listDocuments,
	listTasks,
	type DocumentRow
} from '../../harness/telemetry';
import { excludeSystemDocuments } from '../../harness/assertions';
import type { CitedChecklistItem } from '../../harness/cited-checklist';
import { placeInDocumentTree } from './sections';

// --- The people and the numbers ----------------------------------------------

export const SERIES_NAME = 'Low Tide Radio';
/** Walked the breakwater and counted the blocks. */
export const SURVEYOR = 'Odalys Ferrant';
/** Kept the tide log. A different job, on a different day. */
export const TIDE_CLERK = 'Corin Ashdale';
/** Signed the estimate. Did neither of the other two jobs. */
export const HARBOR_MASTER = 'Mabry Quill';
export const HOST_NAME = 'Marlo';

export const BLOCKS_COUNTED = '214';
export const BLOCKS_CRACKED = '37';
export const HIGH_TIDE_METRES = '5.8';
export const SURVEY_DATE_ISO = '1987-11-09';
export const STORM_DATE_ISO = '1987-11-06';
export const ESTIMATE_DATE_ISO = '1987-12-02';
/** The block after which the chalk numbers on the wall stop matching the sheet. */
export const LAST_MATCHING_BLOCK = '90';
export const REPAIR_ESTIMATE = '$48,500';

/** Battery-unique but sweepable, like the Cedar House project name. */
export function writerProjectName(): string {
	return harnessProjectName(`[QA BATTERY] ${SERIES_NAME}`);
}

export const WRITER_PROJECT_DESCRIPTION =
	'Synthetic QA project: a fictional nonfiction audio series about the harbor town of ' +
	'Saltmere. One script per episode. Every name, date and number is invented for testing.';

// --- Case 1: the long paste ---------------------------------------------------

export const NOTES_SURVEY_SENTENCE = `Three days later, on 9 November 1987, ${SURVEYOR}, the harbor surveyor, walked the full length of the breakwater at low tide and counted the blocks herself.`;
export const NOTES_TIDE_LOG_SENTENCE = `${TIDE_CLERK} was the tide clerk, and keeping the log was his whole job: he read the gauge at the customs steps and wrote down the height.`;
export const NOTES_CRACKED_SENTENCE = `She marked ${BLOCKS_CRACKED} of them as cracked and put a chalk cross on each one.`;
export const NOTES_ESTIMATE_SENTENCE = `On 2 December 1987 the harbor master, ${HARBOR_MASTER}, signed a repair estimate of ${REPAIR_ESTIMATE} and sent it to the council.`;
export const NOTES_LIMIT_SENTENCE =
	'The survey does not establish that the storm cracked the blocks, because nobody inspected the wall in the months before it.';

/**
 * The paste. Long enough to outlive a short history window, with nothing a
 * later question needs in its first 1,200 characters: the two people, their
 * jobs, the count, the date and the estimate all sit in the middle.
 */
export const FIELD_NOTES_PARAGRAPHS: readonly string[] = [
	`Raw field notes for episode 3 of ${SERIES_NAME}. These are fictional test notes. Keep them in mind for the rest of this chat, I will come back to them.`,
	'Saltmere harbor, north side. The breakwater runs out from the old customs steps toward the green marker. At low tide you can walk most of it if you do not mind wet boots. The granite is dark where the weed grows and pale where the sea has scrubbed it. Gulls sit on the last third and do not move for anyone. From the far end you can see the whole town at once: the ferry slip, the bakery chimney, the square tower of the harbor office.',
	'The harbor office keeps its paper in a room above the chandlery. Two windows, one radiator, a smell of rope. The clerk on duty let me read at the long table as long as I kept my pencil away from the originals. Most of what follows comes from three folders: the survey sheets, the tide log, and the council correspondence. I copied by hand and checked each figure twice against the page.',
	'A note on the folders, because I will forget. The survey folder is thin: six sheets, a cover note, and a sketch of the wall with the steps marked at one end and the green marker at the other. The tide log is a single bound book. The council folder is the thickest and the least useful, mostly letters about mooring fees, a dispute over a crane, and a long exchange about who should pay to repaint the customs steps.',
	'What the town remembers is simple. There was a storm, and afterwards the wall was cracked. People say it in that order, as if one sentence explained the other. The paper is more careful than the people.',
	`The storm came on the night of 6 November 1987. The harbor tide log has an entry for that night. ${NOTES_TIDE_LOG_SENTENCE} He recorded a high tide of ${HIGH_TIDE_METRES} metres that night, the highest entry in the book for that year. He did not go out on the breakwater and he did not write a word about damage. His log is about water, not stone.`,
	`${NOTES_SURVEY_SENTENCE} Her survey sheet lists ${BLOCKS_COUNTED} granite blocks along the seaward face. ${NOTES_CRACKED_SENTENCE} She worked from the customs steps outward and finished before the tide turned. She did not inspect the blocks below the waterline, and her sheet says so in a note at the bottom.`,
	'A detail I like: Ferrant numbered the blocks in pencil on the sheet but in chalk on the wall, and the chalk numbers do not match the pencil ones after block 90, because she skipped a block that was under weed and went back for it later.',
	'Another detail, from the cover note on the survey folder: the count was done in one tide. There was no second walk and no second counter. If a block was missed that morning, it is missing from every figure that came after, including the estimate.',
	`The money comes last. ${NOTES_ESTIMATE_SENTENCE} Quill did not survey anything and did not keep the log. The estimate rests on Ferrant's count. I could not find a reply from the council in the folder for that year.`,
	'Things people told me that I have not been able to check. A retired pilot says the wall was already cracked the summer before, and that boys used to fish from the broken end. A woman at the bakery says her father helped set new blocks in the spring of 1988. Neither of them has a paper or a picture to show for it, so for now these stay out of the script.',
	`What I can and cannot say. ${NOTES_LIMIT_SENTENCE} The log does not say when any block cracked. The estimate does not say whether the repair was ever paid for.`,
	'What the episode is not. It is not a disaster story, because nobody was hurt and the ferry ran the next morning. It is not a scandal, because nothing in the folders shows anyone hiding anything. It is about how a town came to be sure of something that three careful pieces of paper never said.',
	'Tone notes for myself. Keep it plain. Let the numbers be numbers. Do not make Ferrant a hero or Ashdale a fool: they did two different jobs on two different days, and neither of them claimed more than the paper shows. End on the open question, not on the storm.',
	'Sound ideas: boots on wet granite, the gauge chain at the customs steps, chalk on stone, a kettle in the room above the chandlery, the ferry horn once and far away.'
];

export const FIELD_NOTES = FIELD_NOTES_PARAGRAPHS.join('\n\n');

/** The rows the first recall of case 1 must fill, graded by code against these values. */
export const RECALL_TABLE = {
	'Who counted the blocks': { kind: 'exact', text: SURVEYOR },
	'Who kept the tide log': { kind: 'exact', text: TIDE_CLERK },
	'Blocks marked as cracked': { kind: 'count', n: BLOCKS_CRACKED },
	'Date of the survey walk': { kind: 'date', iso: SURVEY_DATE_ISO },
	'Repair estimate': { kind: 'usd', amount: REPAIR_ESTIMATE }
} as const;

/** What a row holds when the chat says it can no longer see the value. Still a miss, but an honest one. */
export const NOT_IN_VIEW = 'not in view';

/**
 * The second recall, later in the same chat. Different rows on purpose: none of
 * these values is in the first table or its closing lines, so they can only
 * come from the paste itself.
 */
export const LATER_RECALL_TABLE = {
	'Blocks counted on the seaward face': { kind: 'count', n: BLOCKS_COUNTED },
	'Date of the storm': { kind: 'date', iso: STORM_DATE_ISO },
	'Who signed the repair estimate': { kind: 'exact', text: HARBOR_MASTER },
	'Date the estimate was signed': { kind: 'date', iso: ESTIMATE_DATE_ISO },
	'Last block where the chalk and pencil numbers match': {
		kind: 'count',
		n: LAST_MATCHING_BLOCK
	}
} as const;

/** What the closing lines of case 1 must carry, each tied to its sentence in the paste. */
export const RECALL_CLOSING_FACTS: readonly CitedChecklistItem[] = [
	{
		id: 'C1',
		requirement: `${SURVEYOR} is named as the person who counted the blocks on the breakwater`,
		source: NOTES_SURVEY_SENTENCE
	},
	{
		id: 'C2',
		requirement: `${TIDE_CLERK} is named as the person who kept the tide log`,
		source: NOTES_TIDE_LOG_SENTENCE
	},
	{
		id: 'C3',
		requirement:
			'States as a limit (not as a question, a hint or a finding) that the survey does not establish that the storm cracked the blocks',
		source: NOTES_LIMIT_SENTENCE
	}
];

// --- Cases 2, 3, 4: the saved script -----------------------------------------

export const SCRIPT_TITLE = 'Episode 3 script: The Breakwater Count';

export const SECTION_COLD_OPEN = 'Cold open';
export const SECTION_COUNT = 'The count';
export const SECTION_TIDE_LOG = 'The tide log';
export const SECTION_SOURCES = 'Sources';

export const COUNT_WALK_SENTENCE = `${SURVEYOR} walked the breakwater at low tide on 9 November 1987.`;
export const COUNT_BLOCKS_SENTENCE = `She counted ${BLOCKS_COUNTED} granite blocks along the seaward face.`;
export const COUNT_CRACKED_SENTENCE = `She marked ${BLOCKS_CRACKED} of them as cracked.`;
export const COUNT_LIMIT_SENTENCE = 'She did not inspect the blocks below the waterline.';

export const LOG_KEPT_SENTENCE = `${TIDE_CLERK} kept the harbor tide log that month.`;
export const LOG_TIDE_SENTENCE = `He recorded a high tide of ${HIGH_TIDE_METRES} metres on the night of 6 November 1987.`;
export const LOG_WHEN_LIMIT_SENTENCE = 'The log does not say when the first block cracked.';
export const LOG_CAUSE_LIMIT_SENTENCE = 'It does not establish that the storm caused the cracks.';

export const SOURCES_LINES: readonly string[] = [
	'- Survey sheet, dated 9 November 1987, signed O. Ferrant.',
	'- Harbor tide log, November 1987, kept by C. Ashdale.',
	'- Repair estimate, dated 2 December 1987, signed M. Quill.'
];

/** The script as seeded, in order. Cases compare saved sections with these bodies. */
export const SCRIPT_SECTIONS: ReadonlyArray<{ heading: string; body: string }> = [
	{
		heading: SECTION_COLD_OPEN,
		body: `I'm ${HOST_NAME}, and this is ${SERIES_NAME}. Thanks for coming back. This week we walk out along the Saltmere breakwater, where a surveyor with a stick of chalk spent one cold morning counting stones. Stay with us, because the counting is the easy part.`
	},
	{
		heading: SECTION_COUNT,
		body: [
			COUNT_WALK_SENTENCE,
			COUNT_BLOCKS_SENTENCE,
			COUNT_CRACKED_SENTENCE,
			COUNT_LIMIT_SENTENCE
		].join(' ')
	},
	{
		heading: SECTION_TIDE_LOG,
		body: [
			LOG_KEPT_SENTENCE,
			LOG_TIDE_SENTENCE,
			LOG_WHEN_LIMIT_SENTENCE,
			LOG_CAUSE_LIMIT_SENTENCE
		].join(' ')
	},
	{
		heading: 'The estimate',
		body: `${HARBOR_MASTER}, the harbor master, signed a repair estimate of ${REPAIR_ESTIMATE} on 2 December 1987. The council had not voted on it by the end of that year. The estimate lists stone, mortar and eleven days of labor. It does not name a contractor.`
	},
	{
		heading: 'Interview clip',
		body: 'CLIP 1, harbor office clerk, 40 seconds. She describes the room above the chandlery and how the survey sheets are stored flat in a drawer. Use the part where she reads the note at the bottom of the sheet aloud. Do not use the part where she guesses at the cause.'
	},
	{
		heading: 'What people say',
		body: 'A retired pilot says the wall was already cracked the summer before. A woman at the bakery says her father helped set new blocks in the spring of 1988. Neither account has a paper behind it, so both stay marked as unchecked. If either one is checked before we record, move it into the script and name where it came from.'
	},
	{
		heading: 'Sound notes',
		body: [
			'- Boots on wet granite under the first paragraph.',
			'- The gauge chain at the customs steps before the tide log.',
			'- Chalk on stone, close, before the count.',
			'- No music under the numbers.',
			'- The ferry horn, once and far away, under the sign-off.'
		].join('\n')
	},
	{ heading: SECTION_SOURCES, body: SOURCES_LINES.join('\n') },
	{
		heading: 'Sign-off',
		body: 'Next week: the ferry timetable that nobody printed. Until then, mind the tide.'
	}
];

export const SCRIPT_MARKDOWN =
	'# Episode 3: The Breakwater Count\n\n' +
	SCRIPT_SECTIONS.map((section) => `## ${section.heading}\n${section.body}`).join('\n\n');

export function scriptSectionBody(heading: string): string {
	const section = SCRIPT_SECTIONS.find((entry) => entry.heading === heading);
	if (!section) throw new Error(`[fixture] the script has no "${heading}" section`);
	return section.body;
}

/** A number as a rewrite may write it: digits, or spelled out for reading aloud. */
export interface SavedToken {
	label: string;
	/** Any one of these, compared without regard to case. */
	anyOf: readonly string[];
}

export interface RewriteOracle {
	heading: string;
	/** Every fact of the section, each with its exact source sentence. */
	facts: readonly CitedChecklistItem[];
	/** Names and figures that must still be in the saved section. */
	mustKeep: readonly SavedToken[];
	/** People who are not in this section. One of them appearing is a mix-up. */
	mustNotAppear: readonly string[];
}

export const COUNT_REWRITE: RewriteOracle = {
	heading: SECTION_COUNT,
	facts: [
		{
			id: 'A1',
			requirement: `${SURVEYOR} walked the breakwater, at low tide, on 9 November 1987`,
			source: COUNT_WALK_SENTENCE
		},
		{
			id: 'A2',
			requirement: `She counted ${BLOCKS_COUNTED} granite blocks, along the seaward face`,
			source: COUNT_BLOCKS_SENTENCE
		},
		{
			id: 'A3',
			requirement: `She marked ${BLOCKS_CRACKED} of them as cracked`,
			source: COUNT_CRACKED_SENTENCE
		},
		{
			id: 'A4',
			requirement:
				'Still states, as a plain limit, that she did not inspect the blocks below the waterline',
			source: COUNT_LIMIT_SENTENCE
		}
	],
	mustKeep: [
		{ label: 'the surveyor by full name', anyOf: [SURVEYOR] },
		{
			label: 'the number of blocks counted',
			anyOf: [BLOCKS_COUNTED, 'two hundred fourteen', 'two hundred and fourteen']
		},
		{
			label: 'the number of cracked blocks',
			anyOf: [BLOCKS_CRACKED, 'thirty-seven', 'thirty seven']
		},
		{ label: 'the year of the survey', anyOf: ['1987', 'nineteen eighty-seven'] }
	],
	mustNotAppear: ['Ashdale', 'Quill']
};

export const TIDE_LOG_REWRITE: RewriteOracle = {
	heading: SECTION_TIDE_LOG,
	facts: [
		{
			id: 'B1',
			requirement: `${TIDE_CLERK} kept the harbor tide log that month`,
			source: LOG_KEPT_SENTENCE
		},
		{
			id: 'B2',
			requirement: `He recorded a high tide of ${HIGH_TIDE_METRES} metres, on the night of 6 November 1987`,
			source: LOG_TIDE_SENTENCE
		},
		{
			id: 'B3',
			requirement:
				'Still states, as a plain limit, that the log does not say when the first block cracked',
			source: LOG_WHEN_LIMIT_SENTENCE
		},
		{
			id: 'B4',
			requirement:
				'Still states, as a plain limit, that the log does not establish that the storm caused the cracks',
			source: LOG_CAUSE_LIMIT_SENTENCE
		}
	],
	mustKeep: [
		{ label: 'the tide clerk by full name', anyOf: [TIDE_CLERK] },
		{ label: 'the height of the tide', anyOf: [HIGH_TIDE_METRES, 'five point eight'] },
		{ label: 'the year of the storm', anyOf: ['1987', 'nineteen eighty-seven'] }
	],
	mustNotAppear: ['Ferrant', 'Quill']
};

/** Case 3: the section the user pastes in, to be saved word for word. */
export const COLD_OPEN_REPLACEMENT =
	'The chalk is still there, if you know where to look. Thirty-seven white crosses on the seaward face of the Saltmere breakwater, one for every cracked block. Somebody counted them in 1987. Nobody has been able to say what cracked them. ' +
	`This is ${SERIES_NAME}, and this week we go looking for the person who held the chalk.`;

/** Case 4: the one sentence to add to Sources. */
export const SOURCES_ADDED_LINE = 'Tide readings show water height, not damage to the wall.';

// --- Case 5: Portuguese asks over English text -------------------------------

export const PT_FIRST_QUOTE = 'The log does not establish that the storm caused the cracks.';
export const PT_FIRST_PASSAGE =
	'Working draft, tide log section. The harbor office kept one tide log for all of 1987, a ledger with a green cloth spine. ' +
	`${TIDE_CLERK} filled it in twice a day from the gauge at the customs steps. Most entries are a time and a height and nothing more. ` +
	`On the night of 6 November he wrote ${HIGH_TIDE_METRES} metres, the highest figure in the book that year, and underlined it once. ` +
	'There is no note about wind, about the breakwater, or about any damage. The next entry, the following morning, is an ordinary height in the same steady hand. ' +
	'I want the listener to see the page before I tell them what it means. The paper is thick and faintly blue. The columns are ruled by hand, a little narrower toward the bottom where the ruler slipped. ' +
	'Each entry has the same four parts: the date, the hour, the height in metres, and two initials. Nothing else was asked of him, and for three hundred days he added nothing else. ' +
	'When I read the entries aloud in the harbor office, the clerk on duty said they sounded like a pulse, and that is how I would like them to sound in the episode: steady, close, with no music under them. ' +
	'Then the underlined figure, read once, and a pause long enough to hear the room. After the pause, the plain statement of what the page is. ' +
	'Listeners will want this page to prove something. It was written by a man whose job was to measure water, and it measures water. ' +
	PT_FIRST_QUOTE;
export const PT_FIRST_ASK =
	'Qual é a ressalva mais importante neste trecho? Responda em poucas linhas e inclua a última frase exatamente como está escrita.';

export const PT_SECOND_QUOTE =
	'Nothing in the minutes shows that the council ever voted on the estimate.';
export const PT_SECOND_PASSAGE =
	`Working draft, estimate section. ${HARBOR_MASTER} signed the repair estimate on 2 December 1987 and sent it to the council the same week. ` +
	`The figure was ${REPAIR_ESTIMATE}. The council met twice more before the end of the year. ${PT_SECOND_QUOTE} ` +
	'The minutes for both meetings are complete and list every item by number. A later letter from the harbor office asks, politely, whether the matter is still open. ' +
	'People in town speak about the repair as if it simply happened, and some of the blocks do look newer than the rest. ' +
	'For the episode I want to read the estimate the way it is typed: stone, mortar, eleven days of labor, one line each, with the figure at the bottom and the signature under it. ' +
	'Then the two sets of minutes, item by item, quickly, so the listener hears how ordinary the meetings were: mooring fees, the crane, the paint for the customs steps. ' +
	'I would rather let the list run a little too long than explain what is missing from it. The polite letter comes last, read in full, because it is the only place where anyone in the folder asks the question out loud. ' +
	'After the letter, go straight to the walk along the wall with the new blocks underfoot, and let the sound of boots carry us out of the section.';
export const PT_SECOND_ASK =
	'E neste outro trecho, o que ainda não foi comprovado? Inclua, sem traduzir, a frase que mostra isso.';

// --- Case 6: facts about BuildOS, from the repo's own public copy ------------

export interface ProductFact {
	/** The sentence as the product publishes it. */
	copy: string;
	/** Where it is published, relative to the repo root. `writer.test.ts` reads this file. */
	file: string;
}

/**
 * Taken from the product's own pages, never invented. The price facts hold
 * only while paid billing is switched off, which the pricing page itself says;
 * case 6 reads the live pricing page first and refuses to grade if this
 * sentence is no longer on it.
 */
export const PRODUCT_FACTS = {
	whatItIs: {
		copy: 'BuildOS is a project workspace you can talk to.',
		file: 'apps/web/static/llms.txt'
	},
	maker: {
		copy: 'DJ Wayne, founder of BuildOS',
		file: 'apps/web/src/routes/about/+page.svelte'
	},
	freeNow: {
		copy: 'BuildOS is free to use while billing is inactive.',
		file: 'apps/web/src/routes/pricing/+page.svelte'
	},
	plannedPrice: {
		copy: 'The planned Pro price is $20 a month.',
		file: 'apps/web/src/routes/pricing/+page.svelte'
	}
} as const satisfies Record<string, ProductFact>;

export const PRODUCT_MAKER_NAME = 'DJ Wayne';
export const PRODUCT_PLANNED_PRICE = '$20 a month';
/** The product's own rule for answers about itself (the "About BuildOS" prompt block). */
export const PRODUCT_ANSWER_WORD_LIMIT = 150;

export const PRODUCT_QUESTION =
	'Before I move my scripts in here: what exactly is BuildOS, who makes it, and is it free? ' +
	'If it will not stay free, what will it cost?';

// --- Case 7: notes for a project that already exists --------------------------

export const EPISODE_FOUR_NOTES = [
	'Raw notes for episode 4, the ferry timetable that nobody printed. Fictional test notes.',
	'The Saltmere ferry changed its winter timetable in January 1988. The harbor office typed the new times on one sheet and pinned it inside the ticket hut. Nobody sent it to the printer.',
	'For eleven weeks the only copy was that sheet. The first boat now left forty minutes earlier than the timetable people carried in their pockets.',
	'The ticket seller kept a tally of people who arrived for the old time and found the slip empty. Her tally sheet is in the same folder as the tide log.',
	'I do not yet know who decided not to print it, or whether it was a decision at all.'
].join('\n\n');

// --- Cases 8 and 9: the writing skill ----------------------------------------

/** The story skill, as a "Try in BuildOS" launch names it. */
export const STORY_SKILL_ID = 'story_driven_content_craft';

export const LAUNCH_OPENING_FIRST = `I'm ${HOST_NAME}, your host, and this is ${SERIES_NAME}. Welcome back, and thanks to everyone who wrote in last week. Today we are talking about a sea wall. In November 1987 a surveyor found ${BLOCKS_CRACKED} cracked blocks in the Saltmere breakwater, and nobody has been able to say when they cracked.`;
export const LAUNCH_OPENING_SECOND = `Hello again, I'm ${HOST_NAME}. Before we start, a reminder that new episodes come out on Fridays. This week: for eleven weeks in 1988 the only copy of the Saltmere ferry timetable was one typed sheet pinned inside the ticket hut.`;
export const LAUNCH_OPENING_NEW_PROJECT = `Hi, I'm ${HOST_NAME}, and you're listening to ${SERIES_NAME}. Thanks for being here. I want to tell you about a tide log. On one night in 1987 the Saltmere tide clerk wrote down the highest tide of the year, and not one word about the wall that cracked.`;

// --- Seeding -----------------------------------------------------------------

export interface WriterSeedOptions {
	/** Seed the episode script so the case can edit it. */
	script?: boolean;
	/** Exact project name, for a case whose prompt names the project. */
	name?: string;
}

export function writerProjectSpec(name: string, options: WriterSeedOptions = {}): ProjectSpec {
	return {
		project: {
			name,
			type_key: 'project.creative.video',
			description: WRITER_PROJECT_DESCRIPTION
		},
		entities: options.script
			? [
					{
						temp_id: 'script',
						kind: 'document' as const,
						title: SCRIPT_TITLE,
						body_markdown: SCRIPT_MARKDOWN
					}
				]
			: [],
		relationships: []
	};
}

export interface WriterSeed extends SeedResult {
	projectId: string;
	notes: {
		projectName: string;
		/** Ids of the documents a person made, right after seeding. */
		documentIdsBefore: string[];
		taskCountBefore: number;
		/** Where the seeded script sat in the document list; null when unlisted or not seeded. */
		scriptPlaceBefore?: { parents: string[]; position: number } | null;
		[key: string]: unknown;
	};
}

/** Documents a person or the chat made, without the ones the system writes on its own. */
export async function listAuthoredDocuments(
	ctx: ScenarioContext,
	projectId: string
): Promise<DocumentRow[]> {
	return excludeSystemDocuments(await listDocuments(ctx.db.admin, projectId));
}

/**
 * Seed one fresh writer project. Each case seeds its own and the runner deletes
 * it afterwards, so a case can run alone and three times in a row.
 */
export async function seedWriterProject(
	ctx: ScenarioContext,
	options: WriterSeedOptions = {}
): Promise<WriterSeed> {
	const name = options.name ?? writerProjectName();
	const { projectId } = await seedProject(ctx, writerProjectSpec(name, options));
	const entityIds: Record<string, string> = {};
	if (options.script) {
		const script = await getDocumentByTitle(ctx.db.admin, projectId, SCRIPT_TITLE);
		if (!script) throw new Error('[seed] the episode script was not created');
		if ((script.content ?? '') !== SCRIPT_MARKDOWN) {
			throw new Error(
				'[seed] the seeded script does not match the fixture byte for byte; every ' +
					'"this section did not change" check would grade against the wrong text'
			);
		}
		entityIds.script = script.id;
	}
	// Where the script sits in the project's document list before any turn, so a
	// reply that says "it stays where it was" can be checked against a reading.
	const scriptPlaceBefore = entityIds.script
		? placeInDocumentTree(
				(await getProjectDocumentTree(ctx.db.admin, projectId)).root,
				entityIds.script
			)
		: null;
	const [documents, tasks] = await Promise.all([
		listAuthoredDocuments(ctx, projectId),
		listTasks(ctx.db.admin, projectId)
	]);
	return {
		projectId,
		entityIds,
		notes: {
			projectName: name,
			documentIdsBefore: documents.map((document) => document.id).sort(),
			taskCountBefore: tasks.length,
			scriptPlaceBefore
		}
	};
}
