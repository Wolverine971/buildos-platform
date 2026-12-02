// apps/worker/src/lib/tts/textCleanup.ts
import { Lexer, type Token } from 'marked';

const MAX_NARRATION_CHARS = 1800;
const sentences = new Intl.Segmenter('en', { granularity: 'sentence' });
const spokenDate = new Intl.DateTimeFormat('en-US', {
	month: 'long',
	day: 'numeric',
	year: 'numeric',
	timeZone: 'UTC'
});

export interface BriefNarrationInput {
	briefDate: string;
	executiveSummary: string | null;
	llmAnalysis: string | null;
	priorityActions: string[] | null;
}

// These are the worker's current and former section headings. The persisted
// executive_summary holds the entire page, including a detailed project appendix.
function executiveSection(tokens: Token[]): Token[] {
	const start = tokens.findIndex(
		(token) =>
			token.type === 'heading' &&
			token.depth === 2 &&
			['executive brief', 'executive summary'].includes(token.text.toLowerCase())
	);
	if (start === -1) return [];
	const section = tokens.slice(start + 1);
	const end = section.findIndex((token) => token.type === 'heading' && token.depth <= 2);
	return end === -1 ? section : section.slice(0, end);
}

function spokenContent(token: { tokens?: Token[]; text?: unknown }): string {
	if (token.tokens) return token.tokens.map(spokenToken).join('');
	return typeof token.text === 'string' ? token.text.replace(/\s+/g, ' ') : '';
}

function spokenToken(token: Token): string {
	switch (token.type) {
		case 'list':
			return token.items.map(spokenToken).join('');
		case 'list_item':
		case 'paragraph':
		case 'blockquote':
			return spokenContent(token) + '\n';
		case 'link':
			if (/^(?:https?:\/\/|www\.)/i.test(token.text)) return '';
			return spokenContent(token);
		case 'em':
		case 'strong':
		case 'text':
			return spokenContent(token);
		case 'codespan':
		case 'escape':
			return token.text;
		case 'br':
			return ' ';
		default:
			return '';
	}
}

function speechText(tokens: Token[]): string {
	return tokens
		.map(spokenToken)
		.join('')
		.replace(/&amp;/g, '&')
		.replace(/&/g, ' and ')
		.replace(/%/g, ' percent ')
		.replace(/@/g, ' at ')
		.replace(/[•·]/g, '. ')
		.replace(/[→⇒]/g, ' to ')
		.replace(/[←⇐]/g, ' from ')
		.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '')
		.trim()
		.split(/\n+/)
		.map((line) =>
			line
				.replace(/\s+/g, ' ')
				.replace(/\s+([,.;:!?])/g, '$1')
				.trim()
		)
		.filter((line) => /[\p{L}\p{N}]/u.test(line))
		.map((line) => (/[.!?…]["'”’)]?$/.test(line) ? line : line + '.'))
		.join(' ');
}

function truncateAtSentence(text: string, maxChars: number): string {
	if (text.length <= maxChars) return text;
	let end = 0;
	for (const { segment, index } of sentences.segment(text)) {
		const next = index + segment.trimEnd().length;
		if (next > maxChars) break;
		end = next;
	}
	if (end) return text.slice(0, end);
	return `${text
		.slice(0, maxChars - 1)
		.replace(/\s+\S*$/, '')
		.trimEnd()}…`;
}

export function buildBriefNarrationText(input: BriefNarrationInput): string {
	const page = Lexer.lex(input.executiveSummary ?? '');
	const summary =
		speechText(executiveSection(page)) ||
		speechText(Lexer.lex(input.llmAnalysis ?? '')) ||
		speechText(page);
	const actions = (input.priorityActions ?? [])
		.slice(0, 3)
		.map((action) => speechText(Lexer.lex(action)))
		.filter(Boolean);

	if (!summary && !actions.length) {
		throw new Error('Brief has no narratable text');
	}

	const date = new Date(input.briefDate + 'T00:00:00Z');
	const intro = Number.isNaN(date.getTime())
		? 'Daily brief.'
		: `Daily brief for ${spokenDate.format(date)}.`;
	const budget = MAX_NARRATION_CHARS - intro.length - 1;
	// Leave room for the named actions even on older briefs with a long analysis.
	const priorityLabel = 'Priority actions. ';
	const actionBudget = Math.min(
		actions.join(' ').length,
		(summary ? Math.floor(budget / 3) : budget) - priorityLabel.length
	);
	const lead = truncateAtSentence(
		summary,
		budget - (actions.length ? priorityLabel.length + actionBudget + 1 : 0)
	);
	const additionalActions = actions.filter(
		(action) => !lead.toLowerCase().includes(action.replace(/[.!?]$/, '').toLowerCase())
	);
	const priorities = additionalActions.length
		? priorityLabel + truncateAtSentence(additionalActions.join(' '), actionBudget)
		: '';
	return [intro, lead, priorities].filter(Boolean).join(' ');
}
