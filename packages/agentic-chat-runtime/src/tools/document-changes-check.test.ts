// packages/agentic-chat-runtime/src/tools/document-changes-check.test.ts
//
// The whole step between a draft and the card, with the real checker and the real rebuild:
// only the model's JSON answer is faked. What these catch: a removal reaching the card on a
// quote that is not in the source, on one checker's word alone, or when the check did not
// really cover the draft; and a draft that could not be checked being reported as if the
// research had settled nothing.
import { describe, expect, it } from 'vitest';
import { CHECK_DID_NOT_FINISH, checkAndRebuildDraft } from './document-changes-check';
import {
	DOCUMENT_DRAFT_CHECK_LIMITS,
	createDocumentDraftCheckerV1,
	draftDelta,
	type DocumentDraftCheckInputV1
} from './document-draft-checker';

const BEFORE = [
	'# Sam: questions',
	'',
	'## Background',
	'- Lead guide.',
	'',
	'## Questions',
	'',
	'1. Where did you grow up?',
	'',
	'[Your answer here]',
	'',
	'2. What year did you certify?',
	'',
	'[Your answer here]',
	'',
	'3. Who taught you?',
	'',
	'[Your answer here]'
].join('\n');
// The draft cuts questions 1 and 2 with their answer placeholders.
const AFTER = [
	'# Sam: questions',
	'',
	'## Background',
	'- Lead guide.',
	'',
	'## Questions',
	'',
	'1. Who taught you?',
	'',
	'[Your answer here]'
].join('\n');

const input = (
	over: Partial<DocumentDraftCheckInputV1 & { before: string }> = {}
): DocumentDraftCheckInputV1 & { before: string } => ({
	goal: 'Remove the questions the research already answers.',
	instruction: null,
	title: 'Sam: questions',
	before: BEFORE,
	after: AFTER,
	sources: [
		{
			title: 'Sam dossier',
			project: 'School',
			content: 'Sam grew up in Bend, Oregon. He certified in 2018.',
			truncated: false
		}
	],
	draftUnsure: [],
	...over
});

type Line = { verdict: string; quote?: string };
/** A checker whose model answers each removed line as listed (default: backed up, no quote). */
const checker = (answers: Record<string, Line>, shape?: (answer: unknown) => unknown) =>
	createDocumentDraftCheckerV1(async ({ userPrompt }) => {
		const ids = [...userPrompt.matchAll(/^(R\d+): (.*)$/gm)];
		const answer = {
			depends_on_sources: true,
			removed: ids.map(([, id, text]) => {
				const line = answers[text!] ?? { verdict: 'supported' };
				return {
					id,
					quotes: line.quote ? [{ source: 1, quote: line.quote }] : [],
					verdict: line.verdict,
					why: ''
				};
			}),
			added: []
		};
		return shape ? shape(answer) : answer;
	});

const GOOD: Record<string, Line> = {
	'Where did you grow up?': { verdict: 'supported', quote: 'Sam grew up in Bend, Oregon.' },
	'What year did you certify?': { verdict: 'supported', quote: 'He certified in 2018.' },
	'[Your answer here]': { verdict: 'structure' }
};

describe('checkAndRebuildDraft', () => {
	it('lets a removal through when both checkers quote words that are in the source', async () => {
		const result = await checkAndRebuildDraft([checker(GOOD), checker(GOOD)], input());
		expect(result).toMatchObject({ kind: 'checked', removed: 2, keptBack: 0 });
		if (result.kind !== 'checked') return;
		expect(result.content).toBe(AFTER);
		expect(result.proof).toEqual([
			{
				line: 'Where did you grow up?',
				quote: 'Sam grew up in Bend, Oregon.',
				source: 'Sam dossier'
			},
			{
				line: 'What year did you certify?',
				quote: 'He certified in 2018.',
				source: 'Sam dossier'
			}
		]);
	});

	it('keeps a line whose quote is not in the source, however sure the checker sounds', async () => {
		const invented = {
			...GOOD,
			'What year did you certify?': { verdict: 'supported', quote: 'He certified in 2021.' }
		};
		const result = await checkAndRebuildDraft([checker(invented), checker(invented)], input());
		expect(result).toMatchObject({ kind: 'checked', removed: 1, keptBack: 1 });
		if (result.kind !== 'checked') return;
		expect(result.content).toContain('1. What year did you certify?\n\n[Your answer here]');
		expect(result.content).toContain('2. Who taught you?');
		expect(result.content).not.toContain('grow up');
		expect(result.putBack).toEqual([
			{ line: 'What year did you certify?', why: 'The proof for it could not be confirmed.' }
		]);
	});

	it('does not count a quote that is only part of a word or too short to mean anything', async () => {
		const flimsy = {
			...GOOD,
			'Where did you grow up?': { verdict: 'supported', quote: 'Sam' },
			'What year did you certify?': { verdict: 'supported', quote: 'e certified in 201' }
		};
		const result = await checkAndRebuildDraft([checker(flimsy), checker(flimsy)], input());
		expect(result).toEqual({ kind: 'nothing_proven', keptBack: 2 });
	});

	it('keeps a line one checker doubts, whatever the other says', async () => {
		const doubt = { ...GOOD, 'Where did you grow up?': { verdict: 'partly', quote: 'Bend' } };
		for (const pair of [
			[checker(GOOD), checker(doubt)],
			[checker(doubt), checker(GOOD)]
		]) {
			const result = await checkAndRebuildDraft(pair, input());
			expect(result).toMatchObject({ kind: 'checked', removed: 1, keptBack: 1 });
			if (result.kind !== 'checked') return;
			expect(result.content).toContain('1. Where did you grow up?\n\n[Your answer here]');
			expect(result.putBack[0]?.why).toBe('The research answers only part of it.');
		}
	});

	it('keeps a line when the two checkers point at different passages, and still checks the rest', async () => {
		// Both say "answered", and both quotes are really in the source. One of them is a
		// sentence that has nothing to do with the question.
		const offTopic = {
			...GOOD,
			'What year did you certify?': {
				verdict: 'supported',
				quote: 'Sam grew up in Bend, Oregon.'
			}
		};
		const result = await checkAndRebuildDraft([checker(offTopic), checker(GOOD)], input());
		expect(result).toMatchObject({ kind: 'checked', removed: 1, keptBack: 1 });
		if (result.kind !== 'checked') return;
		expect(result.content).toContain('What year did you certify?');
		expect(result.putBack).toEqual([
			{ line: 'What year did you certify?', why: 'The proof for it could not be confirmed.' }
		]);
	});

	it('counts a longer and a shorter quote of the same passage as agreeing', async () => {
		const longer = {
			...GOOD,
			'What year did you certify?': {
				verdict: 'supported',
				quote: 'Sam grew up in Bend, Oregon. He certified in 2018.'
			}
		};
		const result = await checkAndRebuildDraft([checker(longer), checker(GOOD)], input());
		expect(result).toMatchObject({ kind: 'checked', removed: 2 });
	});

	it('treats a line as layout only when both checkers do', async () => {
		// One checker calls a real question "layout"; the other says nothing settles it.
		const lazy = { ...GOOD, 'What year did you certify?': { verdict: 'structure' } };
		const strict = { ...GOOD, 'What year did you certify?': { verdict: 'unsupported' } };
		const result = await checkAndRebuildDraft([checker(lazy), checker(strict)], input());
		expect(result.kind).toBe('checked');
		if (result.kind !== 'checked') return;
		expect(result.content).toContain('What year did you certify?');
	});

	it('says the check did not finish when an answer is in the wrong shape', async () => {
		const result = await checkAndRebuildDraft(
			[checker(GOOD), checker(GOOD, () => ({ removed: 'all fine' }))],
			input()
		);
		expect(result).toEqual({ kind: 'unchecked', reasons: [CHECK_DID_NOT_FINISH] });
	});

	it('says the check did not finish when a line was left out of the answer', async () => {
		const drops = (answer: any) => ({ ...answer, removed: answer.removed.slice(1) });
		const result = await checkAndRebuildDraft([checker(GOOD), checker(GOOD, drops)], input());
		expect(result).toEqual({ kind: 'unchecked', reasons: [CHECK_DID_NOT_FINISH] });
	});

	it('says the check did not finish when too many lines changed, never that nothing was proven', async () => {
		const many = Array.from(
			{ length: DOCUMENT_DRAFT_CHECK_LIMITS.lines + 1 },
			(_, n) => `${n + 1}. Question number ${n + 1}?`
		).join('\n');
		const result = await checkAndRebuildDraft(
			[checker({}), checker({})],
			input({ before: `# Sheet\n${many}`, after: '# Sheet' })
		);
		expect(result).toEqual({ kind: 'unchecked', reasons: [CHECK_DID_NOT_FINISH] });
	});

	it('shows a draft that only reorders as written, and says why', async () => {
		const reordered = BEFORE.replace('- Lead guide.', '').replace(
			'# Sam: questions',
			'# Sam: questions\n- Lead guide.'
		);
		expect(draftDelta(BEFORE, reordered)).toEqual({ removed: [], added: [] });
		const result = await checkAndRebuildDraft(
			[checker(GOOD), checker(GOOD)],
			input({ after: reordered })
		);
		expect(result.kind).toBe('unchecked');
		if (result.kind !== 'unchecked') return;
		expect(result.reasons[0]).toContain('only moves or renumbers lines');
	});

	it('shows a draft that moves one line and cuts another as written', async () => {
		const moved = AFTER.replace('- Lead guide.\n', '') + '\n- Lead guide.';
		const result = await checkAndRebuildDraft(
			[checker(GOOD), checker(GOOD)],
			input({ after: moved })
		);
		expect(result.kind).toBe('unchecked');
		if (result.kind !== 'unchecked') return;
		expect(result.reasons[0]).toContain('adds, moves or rewrites text');
	});

	it('is never "checked" on one checker, and survives a checker that throws', async () => {
		expect((await checkAndRebuildDraft([checker(GOOD)], input())).kind).toBe('unchecked');
		const broken = async () => {
			throw new Error('provider down');
		};
		expect(await checkAndRebuildDraft([checker(GOOD), broken], input())).toEqual({
			kind: 'unchecked',
			reasons: [CHECK_DID_NOT_FINISH]
		});
	});
});
