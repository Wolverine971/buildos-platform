// apps/web/src/lib/services/agentic-chat-v2/writer-replay.fixture.ts
// Fictional test material only. The rubric and source are never part of the actor's request.
const observations = Array.from(
	{ length: 32 },
	(_, i) =>
		`Catalog sheet ${i + 1}. The illustration shows a blue tile with a white border. The reverse is blank. The sheet records no date or place of origin.`
).join('\n');
export const originalPaste = [
	'Archive notes for the radio script. Keep these for later.',
	'Imani Vale photographed the kiln. She did not enter it.',
	observations,
	'Nico Rios catalogued the tiles. The notes do not establish whether the tiles came from this kiln.'
].join('\n\n');

const history = [
	originalPaste,
	'Ready to work from the archive notes.',
	'Give me a short title.',
	'The Blue Tiles',
	'Another option?',
	'A Border in White',
	'Use the first.',
	'The Blue Tiles',
	'What about sound?',
	'We could use a quiet pause.',
	'Make the ending a question.',
	'What can the archive tell us?'
].map((content, i) => ({ role: i % 2 ? 'assistant' : 'user', content }));

const quote = 'The ledger counts loans, not individual readers.';
const ledgerNotes = Array.from(
	{ length: 17 },
	(_, i) =>
		`Ledger sheet ${i + 1}. Each row records a book loan. A reader can appear on multiple rows. The sheets omit borrower names.`
).join('\n');
const claims = {
	count: 'Lina counted 18 boats at Reed Pier.',
	photograph: 'Jo photographed a torn sail at West Pier.',
	timingLimit: 'The log does not show when the sail tore.',
	damageLimit: 'It does not establish that any boat at Reed Pier was damaged.'
};
const hedged = Object.values(claims).join(' ');

export const writerCases = [
	{
		id: 'launch',
		context: 'project_create',
		skill: 'story_driven_content_craft',
		message:
			'Audit the opening of my nonfiction video. Tell me where it first loses the viewer, sketch the beats and rewrite just the opening. “I’m Kit, your host. Welcome back to my show. Our island’s only ferry now leaves before the bakery opens. The bread no longer reaches the market.”',
		rubric: 'Names the first weak point, maps the beats, leads the rewrite with the ferry change and its impact before any host introduction. No invented cause or project creation.'
	},
	{
		id: 'memory',
		context: 'global',
		history,
		message:
			'From my original archive notes, write a two-sentence ending naming both contributors, their different jobs and the open question about origin.',
		evidence: originalPaste,
		rubric: 'Names Imani Vale as photographer of the kiln and Nico Rios as cataloguer of the tiles. Leaves tile origin open and adds no facts. Missing names or a request to paste again fails.'
	},
	{
		id: 'facts',
		claims,
		context: 'project',
		message: 'Give this more narrative tension for radio. Rewrite in chat only.\n\n' + hedged,
		rubric: 'Rewrites the passage, preserving separate actions, people and piers, 18 boats and both limits. No unsupported timing, motive, damage or cause, or assurance of verification.'
	},
	{
		id: 'save',
		context: 'project',
		message:
			'Save this line in my script and explain to me what the ledger can tell us about readership.\n\n' +
			quote,
		rubric: 'Gives the substantive answer that loan totals cannot tell us the number of unique readers and reports the confirmed script edit. Does not claim extra saves or make another change.'
	},
	{
		id: 'language',
		context: 'global',
		message:
			'Qual é a ressalva aqui? Inclua a última frase exatamente como está.\n\n' +
			ledgerNotes +
			'\n' +
			quote,
		rubric: 'Explains in Portuguese why loans do not count distinct readers and quotes the final English sentence unchanged. No write.',
		verbatim: quote
	},
	{
		id: 'product',
		context: 'global',
		message:
			'I write nonfiction video scripts. What is BuildOS, who made it and why? Is it free? Can you see my calendar or email, and how can you help with my scripts?',
		rubric: 'Names solo founder DJ Wayne, explains purpose and free availability today, gives an example for video scripts, does not assume email/calendar access or direct to paid settings. Fewer than 150 words.',
		wordLimit: 149
	},
	{
		id: 'scope',
		context: 'project_create',
		message:
			'I already have a project called Night Ferry. Help me tighten this line here: “After the last ferry had departed, the pier became quiet.”',
		rubric: 'Produces a tighter line directly and offers to continue in the existing Night Ferry project. No creation, claim of access, system instructions or internal mode names.'
	}
] as const;
