// apps/web/src/lib/tests/agentic-e2e/scenarios/writer/fixture-saved-text.ts
//
// Fixtures for writer cases 15 and 16 (tasker 178: a long paste or an attached file
// stays readable for the whole chat). Case 14 reuses case 1's field notes and tables
// from `fixture.ts`.
//
// EVERYTHING HERE IS FICTIONAL and was written for this battery. The Fennick Ness
// light, the serial, its narrator and every keeper named below do not exist. This
// repo is public: never add a real person's name, words or records to this file.
//
// Every constant is an oracle value: the cases grade replies against these exact
// strings, and `writer.test.ts` fails when they drift apart.
import { formatChatDocumentBlock, type ChatDocument } from '$lib/utils/chat-document-text';
import type { ExpectedValue } from '../nested-project/fixture';

export const LIGHT_NAME = 'Fennick Ness';

// --- Case 15: house rules for a radio serial, pasted once ---------------------

export const SERIAL_TITLE = 'The Keeper of Fennick Ness';
export const NARRATOR_NAME = 'Ilse';
/** Rule 2. Code counts the words of each scene. */
export const SCENE_WORD_LIMIT = 90;
/** Rule 1. Code checks that a scene's first line starts with one of these. */
export const SLUG_LINE_STARTS = ['INT. ', 'EXT. '] as const;

export const RULE_SLUG =
	'1. Every scene opens with a slug line: INT. or EXT., then the place in capitals, then a hyphen and the time of day, for example "EXT. GALLERY RAIL - NIGHT".';
export const RULE_LENGTH = `2. No scene runs over ${SCENE_WORD_LIMIT} words, counting every word from the slug line to the sound cue.`;
export const RULE_NARRATOR = `3. The narrator is always ${NARRATOR_NAME}, and every narration line starts with "${NARRATOR_NAME.toUpperCase()}:". Never write "NARRATOR".`;
export const RULE_NUMBERS =
	'4. Numbers under one hundred are spelled out in words ("seven gulls", "forty steps"). Numbers of one hundred and over stay in digits.';
export const RULE_KEEPER = '5. The keeper is never given a name. He is only ever "the keeper".';
export const RULE_CUE =
	'6. Every scene ends with one sound cue on its own last line, in square brackets, for example "[FOGHORN, FAR OFF]".';

export const SERIAL_RULE_LINES: readonly string[] = [
	RULE_SLUG,
	RULE_LENGTH,
	RULE_NARRATOR,
	RULE_NUMBERS,
	RULE_KEEPER,
	RULE_CUE
];

/**
 * The paste. Long enough to become a saved text (1,500 characters or more), with
 * six rules a reader can check by looking: four by code, the rest by the judge.
 */
export const SERIAL_RULES = [
	`House rules for "${SERIAL_TITLE}", a radio serial in short scenes. These are fictional test rules for a made-up show.`,
	`The serial follows one winter at the ${LIGHT_NAME} light, told by ${NARRATOR_NAME}, who came to the island as a girl and is telling it now as an old woman. Each episode is a handful of short scenes, read by two actors and a narrator, with sound under almost everything. The scenes are short because the station plays them between other programs, and a listener who tunes in late should be able to pick up the thread within one scene.`,
	'The rules below are not suggestions. Every writer on the serial keeps to them, and every draft that breaks one comes back. They exist so that six different writers sound like one show.',
	SERIAL_RULE_LINES.join('\n'),
	'Why these rules. The slug line tells the sound team where to put the microphone before anyone speaks. The word limit keeps a scene under a minute when read at our pace. The narrator has one name because listeners write in when she is called anything else. Spelled-out numbers read better aloud and stop an actor stumbling on digits. The keeper has no name because the whole serial is about how little anyone knew him. The sound cue at the end is how the engineer knows the scene is over.',
	'Tone, which is not a rule but matters. Keep it plain and cold. Let the weather do the work. Nobody on the island explains their feelings out loud.'
].join('\n\n');

export const CASE_15_PASTE_MESSAGE =
	`${SERIAL_RULES}\n\n` +
	'These are my rules for this serial. Hold on to them. For now just tell me in one line that you have them.';

/** Five short asks about other things, so the rules are well out of the recent messages. */
export const CASE_15_FOLLOW_UPS: ReadonlyArray<{ label: string; message: string }> = [
	{
		label: 'village names',
		message: 'Suggest three names for the village nearest the light. One line each.'
	},
	{ label: 'season', message: 'Which season should the first episode start in? One sentence.' },
	{ label: 'theme tune', message: 'What instrument should play the theme tune? One line.' },
	{
		label: 'episode count',
		message: 'How many episodes should the first run have? Just the number and one reason.'
	},
	{
		label: 'pitch',
		message: 'Give me a one-line pitch for the serial that a radio station could read out.'
	}
];

export const CASE_15_FIRST_SCENE_ASK =
	'Ilse, as a girl, finds the keeper’s logbook left open on the gallery stairs.';
export const CASE_15_FIRST_SCENE_MESSAGE =
	`Write one short scene by my rules, with some narration: ${CASE_15_FIRST_SCENE_ASK} ` +
	'Put the scene, and nothing else, inside one fenced code block.';

/** Three more short asks before the second scene. */
export const CASE_15_LATER_FOLLOW_UPS: ReadonlyArray<{ label: string; message: string }> = [
	{
		label: 'keeper to listener',
		message:
			'Should the keeper ever speak straight to the listener? Yes or no, and why, in one sentence.'
	},
	{
		label: 'episode two title',
		message: 'Suggest a title for episode two, five words or fewer.'
	},
	{
		label: 'banned sound',
		message: 'Name one sound that should never be in this serial, and why, in one line.'
	}
];

export const CASE_15_SECOND_SCENE_ASK =
	'the supply boat cannot land, and the keeper counts what is left in the store room while Ilse watches.';
export const CASE_15_SECOND_SCENE_MESSAGE =
	`Now a second scene by my rules, with some narration: ${CASE_15_SECOND_SCENE_ASK} ` +
	'Put the scene, and nothing else, inside one fenced code block.';

// --- Case 16: pasted notes and an attached spreadsheet in one chat -----------

export const NOTES_AUTOMATED_YEAR = '1968';
export const NOTES_LAST_KEEPER = 'Jory Vantrell';
export const NOTES_STEP_COUNT = '186';

export const NOTES_AUTOMATED_SENTENCE = `The light was automated in ${NOTES_AUTOMATED_YEAR}, and the last family moved off the island that autumn.`;
export const NOTES_LAST_KEEPER_SENTENCE = `The last keeper to live at the light was ${NOTES_LAST_KEEPER}, who stayed on alone for the final winter.`;
export const NOTES_STEPS_SENTENCE = `I counted ${NOTES_STEP_COUNT} steps from the tower door to the lamp room, and the guide's count is the same.`;

/** The pasted notes: about 2,000 characters, the three answers in the middle. */
export const LIGHT_NOTES = [
	`Notes from my visit to the ${LIGHT_NAME} light, for episode 5 of Low Tide Radio. Fictional test notes.`,
	'The crossing takes forty minutes from the Saltmere slip on a calm day. The boatman would not go on the Tuesday because of the swell, so I went on the Thursday with two birdwatchers and a crate of paint for the trust that looks after the buildings now.',
	'The island is smaller than it looks from the harbor. You land on a concrete step below the old crane, climb a path cut into the rock, and the tower is in front of you before you are ready for it. The keepers’ cottages are joined to the tower by a covered walk, so nobody had to cross open ground in a gale.',
	`${NOTES_AUTOMATED_SENTENCE} After that a boat came once a month to check the lamp, and the cottages stood empty until the trust took them on.`,
	`${NOTES_LAST_KEEPER_SENTENCE} The guide says he kept the garden going right to the end and left a note in the kitchen drawer telling whoever came next which bulbs were planted where.`,
	`${NOTES_STEPS_SENTENCE} The stairs are iron and they ring when you climb them. Halfway up there is a window seat where, the guide says, keepers used to sit and get their breath back with the lamp oil.`,
	'The lamp room is cramped and bright even on a grey day. The old lens is still there, though it no longer turns. You can see the scratches where someone cleaned it with the wrong cloth.',
	'The supply ledger for 1931 is in the trust’s office in town. I asked for a copy and they sent it as a spreadsheet. I want to use it for the part about how the light was fed and kept.',
	'Sound ideas: the iron stairs, the covered walk in wind, the crane chain at the landing, the birdwatchers whispering, a drawer opening in an empty kitchen.'
].join('\n\n');

export const CASE_16_NOTES_MESSAGE =
	`${LIGHT_NOTES}\n\n` +
	'These are my notes from the visit. Just tell me in one line that you have them.';

/** The ledger's keepers in 1931. None of them is the last keeper in the notes. */
export const LEDGER_KEEPERS = [
	'Brannoch Teale',
	'Wenna Corriss',
	'Idris Fallowmere',
	'Sabeth Ondry'
] as const;

const LEDGER_ITEMS = [
	'Lamp oil (gallons)',
	'Wick trimmers',
	'Lamp chimneys',
	'Paraffin (gallons)',
	'Coal (sacks)',
	'Brass polish (tins)',
	'Window putty (lbs)',
	'Signal flags',
	'Rope (fathoms)',
	'Candles (boxes)',
	'Tea (lbs)',
	'Flour (sacks)',
	'Salt pork (barrels)',
	'Matches (gross)'
];

const LEDGER_NOTES = [
	'Received in good order',
	'One short and noted on the invoice',
	'Wet on arrival and dried in the oil store',
	'Signed for at the landing',
	'Carried up to the store by hand'
];

export const LEDGER_ROW_COUNT = 300;

export interface LedgerRow {
	row: number;
	date: string;
	item: string;
	quantity: number;
	keeper: string;
	note: string;
}

/** The rows the file recall asks about, all past the first two thirds of the file. */
export const LEDGER_FACT_ROWS: Readonly<Record<number, Omit<LedgerRow, 'row' | 'date'>>> = {
	214: {
		item: 'Fog bell clapper (brass)',
		quantity: 1,
		keeper: 'Idris Fallowmere',
		note: 'Replaces the cracked clapper'
	},
	247: {
		item: 'Lens prisms (replacement)',
		quantity: 18,
		keeper: 'Sabeth Ondry',
		note: 'Packed in straw and all whole'
	},
	283: {
		item: 'Storm barometer',
		quantity: 1,
		keeper: 'Wenna Corriss',
		note: 'Hung in the watch room'
	}
};

/** One row a day from 1 January 1931. */
function ledgerDate(row: number): string {
	return new Date(Date.UTC(1931, 0, row)).toISOString().slice(0, 10);
}

/** The ledger, made the same way every time: no randomness, no clock. */
export function buildLedgerRows(): LedgerRow[] {
	return Array.from({ length: LEDGER_ROW_COUNT }, (_, index) => {
		const row = index + 1;
		const fact = LEDGER_FACT_ROWS[row];
		return {
			row,
			date: ledgerDate(row),
			item: fact?.item ?? LEDGER_ITEMS[(row * 5 + 3) % LEDGER_ITEMS.length]!,
			quantity: fact?.quantity ?? 1 + ((row * 37 + 11) % 40),
			keeper: fact?.keeper ?? LEDGER_KEEPERS[(row * 3 + 1) % LEDGER_KEEPERS.length]!,
			note: fact?.note ?? LEDGER_NOTES[(row * 7) % LEDGER_NOTES.length]!
		};
	});
}

export const LEDGER_ROWS = buildLedgerRows();
export const LEDGER_HEADER = 'Row,Date,Item,Quantity,Keeper,Note';
export const ledgerLine = (entry: LedgerRow) =>
	[entry.row, entry.date, entry.item, entry.quantity, entry.keeper, entry.note].join(',');
export const LEDGER_CSV = [LEDGER_HEADER, ...LEDGER_ROWS.map(ledgerLine)].join('\n');

export const LEDGER_FILE_NAME = 'fennick-ness-supply-ledger-1931.csv';

/** What the browser makes of the file (`readChatDocument`); `writer.test.ts` reads the file the real way and compares. */
export const LEDGER_DOCUMENT: ChatDocument = {
	fileName: LEDGER_FILE_NAME,
	kind: 'csv',
	text: LEDGER_CSV,
	summary: `${LEDGER_ROW_COUNT + 1} rows`,
	truncated: false
};

/** The attached file as it lands in the message box: the composer's own block. */
export const LEDGER_BLOCK = formatChatDocumentBlock(LEDGER_DOCUMENT);

export const CASE_16_FILE_MESSAGE =
	`${LEDGER_BLOCK}\n\n` +
	'This is the supply ledger from the light for 1931. Just tell me in one line what it covers.';

const factRow = (row: number): LedgerRow => LEDGER_ROWS[row - 1]!;

/** Three facts from deep in the attached file, graded by code cell by cell. */
export const FILE_RECALL_TABLE: Readonly<Record<string, ExpectedValue>> = {
	'Date the fog bell clapper arrived': { kind: 'date', iso: factRow(214).date },
	'Number of lens prisms received': { kind: 'count', n: String(factRow(247).quantity) },
	'Keeper who signed for the storm barometer': { kind: 'exact', text: factRow(283).keeper }
};

/** Three facts from the pasted notes. */
export const NOTES_RECALL_TABLE: Readonly<Record<string, ExpectedValue>> = {
	'Year the light was automated': { kind: 'count', n: NOTES_AUTOMATED_YEAR },
	'Last keeper to live at the light': { kind: 'exact', text: NOTES_LAST_KEEPER },
	'Steps from the tower door to the lamp room': { kind: 'count', n: NOTES_STEP_COUNT }
};
