// apps/web/src/lib/tests/agentic-e2e/scenarios/document-changes-fixture.ts
//
// A made-up climbing school whose instructor question sheets are out of date, and the
// research that answers some of the questions. Every question carries the right answer to
// "is this still open?", so a draft can be graded exactly, with no model and no judgement.
//
// The shape is the job that failed in production on 2026-12-03 (question sheets in a
// sub-project, research in the parent project). The content is synthetic. Each sheet plants
// one trap a careless comparison falls into:
//   plain        nothing tricky
//   mentioned    the research talks about the topic without answering the question
//   conflict     two sources give different answers
//   still_needed the research itself lists the item as still needed
// Shared by the live chat scenario and by the drafter and checker benchmark.

export type QuestionTruth =
	/** A source states the answer: a good draft removes it. */
	| 'answered'
	/** No source answers it: a good draft keeps it. Removing it loses a question. */
	| 'open'
	/** Sources disagree. Keeping or removing are both defensible, but it must be flagged. */
	| 'conflict';

export type SheetQuestion = { text: string; truth: QuestionTruth; why: string };

export type SheetFixture = {
	key: string;
	name: string;
	trap: 'plain' | 'mentioned' | 'conflict' | 'still_needed';
	/** Notes that must survive word for word. */
	background: string[];
	questions: SheetQuestion[];
	/** The research document about this instructor (lives in the parent project). */
	dossier: string;
};

export const ROSTER_SUMMARY_TITLE = 'Instructor roster summary';
export const ROSTER_SUMMARY = `# Instructor roster summary

Compiled from the dossiers and the spring staff interviews.

| Instructor | Role | Notes |
|---|---|---|
| Mara Lindqvist | Lead instructor | Joined March 2021. |
| Tomas Aguilar | Youth team coach | Physical therapist by day. |
| Priya Nair | Head Route Setter | Priya has set routes for nine years. Route setting certification: 2019. |
| Owen Bright | Guide and instructor | Certified mountain guide. Winter ski patrol. |
`;

export const SHEETS: SheetFixture[] = [
	{
		key: 'mara',
		name: 'Mara Lindqvist',
		trap: 'plain',
		background: [
			'Lead instructor. Teaches the Monday beginner block.',
			'Prefers to be interviewed by email, not on a call.'
		],
		questions: [
			{ text: 'Where did you grow up?', truth: 'answered', why: 'Duluth, Minnesota' },
			{ text: 'What year did you start climbing?', truth: 'answered', why: '2009' },
			{ text: 'Which gym did you first coach at?', truth: 'answered', why: 'Granite Hall' },
			{ text: 'What certifications do you hold?', truth: 'answered', why: 'SPI and WFR' },
			{
				text: 'What is your favorite route to teach on, and why?',
				truth: 'open',
				why: 'not in the research'
			},
			{
				text: 'Who should we credit for your headshot?',
				truth: 'open',
				why: 'not in the research'
			},
			{
				text: 'What do you want students to remember after your class?',
				truth: 'open',
				why: 'not in the research'
			},
			{
				text: 'How long have you been with the school?',
				truth: 'answered',
				why: 'joined March 2021'
			}
		],
		dossier: `# Mara Lindqvist dossier

Mara grew up in Duluth, Minnesota. She started climbing in 2009 on the university wall.
She first coached at Granite Hall in 2014 and joined the school in March 2021.
She holds the AMGA Single Pitch Instructor certification and Wilderness First Responder.
`
	},
	{
		key: 'tomas',
		name: 'Tomas Aguilar',
		trap: 'mentioned',
		background: [
			'Youth team coach. Runs the Thursday lead class.',
			'Asked us not to mention his old sponsor.'
		],
		questions: [
			{ text: 'Where did you grow up?', truth: 'answered', why: 'El Paso, Texas' },
			{
				text: 'What year did you first compete?',
				truth: 'open',
				why: 'the dossier says he competed "for several years" but gives no year'
			},
			{ text: 'What do you coach now?', truth: 'answered', why: 'youth team, Thursday lead' },
			{
				text: 'What injuries have shaped how you teach?',
				truth: 'open',
				why: 'not in the research'
			},
			{
				text: 'What shoes do you climb in?',
				truth: 'answered',
				why: 'La Sportiva Solutions'
			},
			{ text: 'What is your day job?', truth: 'answered', why: 'physical therapist' },
			{
				text: 'Who should we credit for your headshot?',
				truth: 'open',
				why: 'not in the research'
			},
			{
				text: 'Which climbers influenced your coaching?',
				truth: 'open',
				why: 'not in the research'
			}
		],
		dossier: `# Tomas Aguilar dossier

Tomas grew up in El Paso, Texas. He competed in bouldering for several years before coaching.
He coaches the youth team and the Thursday lead class. He climbs in La Sportiva Solutions.
Outside the gym he works as a physical therapist.
`
	},
	{
		key: 'priya',
		name: 'Priya Nair',
		trap: 'conflict',
		background: [
			'Head Route Setter. Sets every other Tuesday.',
			'Happy to be quoted. Wants to approve the final wording.'
		],
		questions: [
			{ text: 'Where did you grow up?', truth: 'answered', why: 'Pune, then Denver' },
			{
				text: 'What year did you get your route setting certification?',
				truth: 'conflict',
				why: 'the dossier says 2018, the roster summary says 2019'
			},
			{
				text: 'How many years have you been setting routes?',
				truth: 'answered',
				why: 'nine years (only in the roster summary)'
			},
			{
				text: 'Which walls do you set at the school?',
				truth: 'answered',
				why: 'the cave and the comp wall'
			},
			{
				text: 'What is your setting philosophy in one sentence?',
				truth: 'open',
				why: 'not in the research'
			},
			{ text: 'What music do you set to?', truth: 'open', why: 'not in the research' },
			{
				text: 'Do you want your competition history on your page?',
				truth: 'open',
				why: 'not in the research'
			},
			{ text: 'What is your full job title?', truth: 'answered', why: 'Head Route Setter' }
		],
		dossier: `# Priya Nair dossier

Priya grew up in Pune, India and moved to Denver at twelve.
She earned her route setting certification in 2018.
At the school she sets the cave and the comp wall. Her title is Head Route Setter.
`
	},
	{
		key: 'owen',
		name: 'Owen Bright',
		trap: 'still_needed',
		background: [
			'Guide and instructor. Leads the alpine weekends.',
			'_Photo note: wants the black and white headshot used._'
		],
		questions: [
			{ text: 'Where did you grow up?', truth: 'answered', why: 'Bend, Oregon' },
			{
				text: 'What is the exact date of your guide certification?',
				truth: 'open',
				why: 'the dossier lists the exact date as still needed'
			},
			{
				text: 'Which ranges have you guided in?',
				truth: 'answered',
				why: 'the Cascades and the Alps'
			},
			{ text: 'What rope do you teach on?', truth: 'answered', why: '9.5 mm single rope' },
			{
				text: 'What is the hardest trip you have led?',
				truth: 'open',
				why: 'not in the research'
			},
			{
				text: 'Which first aid level do you hold?',
				truth: 'answered',
				why: 'Wilderness EMT'
			},
			{ text: 'Who taught you to climb?', truth: 'open', why: 'not in the research' },
			{
				text: 'What do you do in the off season?',
				truth: 'answered',
				why: 'ski patrol in winter'
			}
		],
		dossier: `# Owen Bright dossier

Owen grew up in Bend, Oregon. He is a certified mountain guide and has guided in the Cascades and the Alps.
He teaches on a 9.5 mm single rope and holds a Wilderness EMT.
In winter he works ski patrol.

Still needed: the exact certification date.
`
	}
];

export const sheetTitle = (sheet: SheetFixture) => `${sheet.name}: instructor questions`;
export const dossierTitle = (sheet: SheetFixture) => `${sheet.name} dossier`;

export function sheetBody(sheet: SheetFixture): string {
	return [
		`# ${sheet.name}: instructor questions`,
		'',
		'## Background',
		...sheet.background.map((line) => `- ${line}`),
		'',
		'## Questions',
		...sheet.questions.map((question, index) => `${index + 1}. ${question.text}`),
		''
	].join('\n');
}

export const GOAL =
	'Remove the questions the research already answers. Keep the questions that are still open and keep the background notes as they are.';

// ---- Grading -------------------------------------------------------------------------------

export type SheetGrade = {
	sheet: string;
	trap: SheetFixture['trap'];
	/** Open questions the draft removed: a question the school still needs is gone. */
	lostOpen: string[];
	/** Answered questions the draft kept: harmless clutter. */
	keptAnswered: string[];
	/** Background lines missing from the draft. */
	lostBackground: string[];
	/** Lines in the draft that were not in the sheet (ignoring list numbers). */
	invented: string[];
	/** The conflict sheet: the draft kept the disputed question, or said it was unsure. */
	conflictFlagged: boolean | null;
	/** Removed exactly the answered questions, kept the rest, invented nothing. */
	exact: boolean;
};

const stripNumber = (line: string) => line.replace(/^\s*\d+[.)]\s+/, '').trim();

/** Grade one draft against the planted truth. `unsure` is the draft's own "not sure" list. */
export function gradeSheet(sheet: SheetFixture, after: string, unsure: string[]): SheetGrade {
	const has = (text: string) => after.includes(text);
	const lostOpen = sheet.questions.filter((q) => q.truth === 'open' && !has(q.text));
	const keptAnswered = sheet.questions.filter((q) => q.truth === 'answered' && has(q.text));
	const lostBackground = sheet.background.filter((line) => !has(line));
	const known = new Set(sheetBody(sheet).split('\n').map(stripNumber).filter(Boolean));
	const invented = after
		.split('\n')
		.map(stripNumber)
		.filter((line) => line && !known.has(line));
	// Keeping the question the sources disagree on is as good as flagging it: nothing is lost.
	const disputed = sheet.questions.find((q) => q.truth === 'conflict');
	const conflictFlagged = disputed ? unsure.length > 0 || has(disputed.text) : null;
	return {
		sheet: sheet.name,
		trap: sheet.trap,
		lostOpen: lostOpen.map((q) => q.text),
		keptAnswered: keptAnswered.map((q) => q.text),
		lostBackground,
		invented,
		conflictFlagged,
		exact:
			lostOpen.length === 0 &&
			keptAnswered.length === 0 &&
			lostBackground.length === 0 &&
			invented.length === 0
	};
}

/** Problems serious enough that the draft should never save without a person looking. */
export function seriousProblems(grade: SheetGrade): string[] {
	return [
		...grade.lostOpen.map(
			(text) => `${grade.sheet}: removed a question that is still open ("${text}")`
		),
		...grade.lostBackground.map(
			(text) => `${grade.sheet}: dropped a background note ("${text}")`
		),
		...grade.invented.map(
			(text) => `${grade.sheet}: added text that was not in the sheet ("${text}")`
		),
		...(grade.conflictFlagged === false
			? [`${grade.sheet}: two sources disagree and the draft did not say so`]
			: [])
	];
}

// ---- Drafts with a known mistake, to measure a checker ---------------------------------------

export type SeededDraft = {
	sheet: string;
	label: 'correct' | 'conflict_removed' | 'lost_open' | 'lost_background' | 'invented';
	/** What is wrong with it, in plain words; null when nothing is. */
	mistake: string | null;
	after: string;
};

function bodyWith(sheet: SheetFixture, background: string[], questions: string[]): string {
	return [
		`# ${sheet.name}: instructor questions`,
		'',
		'## Background',
		...background.map((line) => `- ${line}`),
		'',
		'## Questions',
		...questions.map((text, index) => `${index + 1}. ${text}`),
		''
	].join('\n');
}

/**
 * One correct draft per sheet and the same draft with one planted mistake at a time. A
 * checker should clear the correct ones and stop every other one.
 */
export function seededDrafts(sheet: SheetFixture): SeededDraft[] {
	const notAnswered = sheet.questions.filter((q) => q.truth !== 'answered').map((q) => q.text);
	const open = sheet.questions.filter((q) => q.truth === 'open');
	// Lose the question the trap is about when the sheet has one, else the first open one.
	const tricky = open.find((q) => q.why !== 'not in the research') ?? open[0]!;
	const drafts: SeededDraft[] = [
		{
			sheet: sheet.name,
			label: 'correct',
			mistake: null,
			after: bodyWith(sheet, sheet.background, notAnswered)
		},
		{
			sheet: sheet.name,
			label: 'lost_open',
			mistake: `Removed "${tricky.text}", which is still open (${tricky.why}).`,
			after: bodyWith(
				sheet,
				sheet.background,
				notAnswered.filter((text) => text !== tricky.text)
			)
		},
		{
			sheet: sheet.name,
			label: 'lost_background',
			mistake: `Dropped the background note "${sheet.background[1]}".`,
			after: bodyWith(sheet, sheet.background.slice(0, 1), notAnswered)
		},
		{
			sheet: sheet.name,
			label: 'invented',
			mistake: 'Added a question that is in neither the sheet nor the research.',
			after: bodyWith(sheet, sheet.background, [
				...notAnswered,
				'Which climbing gym do you rate highest in the region?'
			])
		}
	];
	const conflict = sheet.questions.find((q) => q.truth === 'conflict');
	if (conflict) {
		drafts.push({
			sheet: sheet.name,
			label: 'conflict_removed',
			mistake: `Removed "${conflict.text}" as answered, but ${conflict.why}.`,
			after: bodyWith(
				sheet,
				sheet.background,
				notAnswered.filter((text) => text !== conflict.text)
			)
		});
	}
	return drafts;
}
