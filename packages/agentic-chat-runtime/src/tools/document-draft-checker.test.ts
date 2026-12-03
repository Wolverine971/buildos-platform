// packages/agentic-chat-runtime/src/tools/document-draft-checker.test.ts
import { describe, expect, it, vi } from 'vitest';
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
	'1. Where did you grow up?',
	'2. What year did you certify?',
	'3. Who taught you?',
	''
].join('\n');
const AFTER = [
	'# Sam: questions',
	'',
	'## Background',
	'- Lead guide.',
	'',
	'## Questions',
	'1. Who taught you?'
].join('\n');

const input = (over: Partial<DocumentDraftCheckInputV1> = {}): DocumentDraftCheckInputV1 => ({
	goal: 'Remove the questions the research already answers.',
	instruction: null,
	title: 'Sam: questions',
	before: BEFORE,
	after: AFTER,
	sources: [
		{
			title: 'Sam dossier',
			project: 'School',
			content: 'Sam grew up in Bend. Certified in 2018.',
			truncated: false
		},
		{
			title: 'Roster',
			project: 'School',
			content: '| Sam | Certified: 2019 |',
			truncated: false
		}
	],
	draftUnsure: [],
	...over
});

const answer = (removed: unknown[], added: unknown[] = []) => ({
	depends_on_sources: true,
	removed,
	added
});
const grewUp = {
	id: 'R1',
	quotes: [{ source: 1, quote: 'Sam grew up in Bend.' }],
	verdict: 'supported',
	why: 'stated'
};
const certified = {
	id: 'R2',
	quotes: [{ source: 1, quote: 'Certified in 2018.' }],
	verdict: 'supported',
	why: 'stated'
};

describe('draftDelta', () => {
	it('ignores renumbering, order and blank lines', () => {
		expect(draftDelta(BEFORE, AFTER)).toEqual({
			removed: ['Where did you grow up?', 'What year did you certify?'],
			added: []
		});
	});

	it('counts a repeated line once per copy', () => {
		expect(draftDelta('- a\n- a\n- b', '- a\n- c')).toEqual({
			removed: ['a', 'b'],
			added: ['c']
		});
	});
});

describe('document draft checker', () => {
	it('is clear when every removed line has a passage that is really in its source', async () => {
		const check = createDocumentDraftCheckerV1(async () => answer([grewUp, certified]));
		const result = await check(input());
		expect(result.verdict).toBe('clear');
		expect(result.reasons).toEqual([]);
		expect(result.removed.map((line) => line.quotes[0]?.found)).toEqual([true, true]);
	});

	it('finds a passage whatever its case, spacing or emphasis marks', async () => {
		const check = createDocumentDraftCheckerV1(async () =>
			answer([
				grewUp,
				{ ...certified, quotes: [{ source: 2, quote: 'sam  | certified: 2019' }] }
			])
		);
		expect((await check(input())).verdict).toBe('clear');
	});

	it('sends the draft to the person when the passage is not in the source', async () => {
		const check = createDocumentDraftCheckerV1(async () =>
			answer([grewUp, { ...certified, quotes: [{ source: 1, quote: 'Certified in 2021.' }] }])
		);
		const result = await check(input());
		expect(result.verdict).toBe('look');
		expect(result.reasons[0]).toContain('is not in the sources');
	});

	it('does not count a passage attributed to the wrong source', async () => {
		const check = createDocumentDraftCheckerV1(async () =>
			answer([
				{ ...grewUp, quotes: [{ source: 2, quote: 'Sam grew up in Bend.' }] },
				certified
			])
		);
		expect((await check(input())).verdict).toBe('look');
	});

	it('sends the draft to the person when sources disagree or nothing settles a line', async () => {
		const check = createDocumentDraftCheckerV1(async () =>
			answer([
				{ ...grewUp, verdict: 'unsupported', quotes: [] },
				{ ...certified, verdict: 'sources_disagree' }
			])
		);
		const result = await check(input());
		expect(result.verdict).toBe('look');
		expect(result.reasons).toEqual([
			'Removed "Where did you grow up?", and nothing in the sources settles it.',
			'Removed "What year did you certify?", but the sources give different answers.'
		]);
	});

	it('does not accept a removal the sources answer only in part', async () => {
		const check = createDocumentDraftCheckerV1(async () =>
			answer([
				grewUp,
				{ ...certified, asks: 'year; class', answer: '2018', verdict: 'partly' }
			])
		);
		const result = await check(input());
		expect(result.verdict).toBe('look');
		expect(result.reasons).toEqual([
			'Removed "What year did you certify?", but the sources answer only part of it.'
		]);
		expect(result.removed.map((line) => line.ok)).toEqual([true, false]);
	});

	it('lets a heading or empty placeholder go without proof, and nothing else', async () => {
		const before = `${BEFORE}\n[Your answer here]`;
		const check = createDocumentDraftCheckerV1(async () =>
			answer([
				grewUp,
				certified,
				{ id: 'R3', quotes: [], verdict: 'structure', why: 'placeholder' }
			])
		);
		const result = await check(input({ before }));
		expect(result.verdict).toBe('clear');
		expect(result.removed[2]).toMatchObject({ verdict: 'structure', ok: true });
	});

	it('treats a line the check skipped, or an unreadable answer, as not checked', async () => {
		const skipped = await createDocumentDraftCheckerV1(async () => answer([grewUp]))(input());
		expect(skipped.verdict).toBe('look');
		expect(skipped.removed[1]?.verdict).toBe('unchecked');
		const unreadable = await createDocumentDraftCheckerV1(async () => 'no')(input());
		expect(unreadable.removed.map((line) => line.verdict)).toEqual(['unchecked', 'unchecked']);
	});

	it('flags added text that is in no source', async () => {
		const check = createDocumentDraftCheckerV1(async () =>
			answer(
				[grewUp, certified],
				[{ id: 'A1', quotes: [], verdict: 'unsupported', why: 'new' }]
			)
		);
		const result = await check(input({ after: `${AFTER}\n2. What is your favorite knot?` }));
		expect(result.reasons).toEqual([
			'Added "What is your favorite knot?", which is in none of the sources.'
		]);
	});

	it('accepts a removal without a passage only when the goal does not depend on the sources', async () => {
		const bare = [
			{ ...grewUp, quotes: [] },
			{ ...certified, quotes: [] }
		];
		const depends = await createDocumentDraftCheckerV1(async () => answer(bare))(input());
		expect(depends.verdict).toBe('look');
		const independent = await createDocumentDraftCheckerV1(async () => ({
			...answer(bare),
			depends_on_sources: false
		}))(input({ goal: 'Remove the first two questions.' }));
		expect(independent.verdict).toBe('clear');
	});

	it('never clears a draft that was unsure, or one checked against a cut source', async () => {
		const complete = async () => answer([grewUp, certified]);
		const unsure = await createDocumentDraftCheckerV1(complete)(
			input({ draftUnsure: ['Two years given.'] })
		);
		expect(unsure.verdict).toBe('look');
		const cut = input();
		cut.sources[0]!.truncated = true;
		expect((await createDocumentDraftCheckerV1(complete)(cut)).verdict).toBe('look');
	});

	it('makes no model call when nothing changed or too much did', async () => {
		const complete = vi.fn(async () => answer([]));
		const check = createDocumentDraftCheckerV1(complete);
		expect((await check(input({ after: BEFORE }))).verdict).toBe('clear');
		const many = Array.from(
			{ length: DOCUMENT_DRAFT_CHECK_LIMITS.lines + 1 },
			(_, n) => `- line ${n}`
		).join('\n');
		const result = await check(input({ before: many, after: '# Empty' }));
		expect(result.verdict).toBe('look');
		expect(result.reasons[0]).toBe('Too many lines changed to check one by one.');
		expect(complete).not.toHaveBeenCalled();
	});

	describe('a long list of changed lines', () => {
		const count = DOCUMENT_DRAFT_CHECK_LIMITS.lines_per_call * 2 + 3;
		const long = Array.from({ length: count }, (_, n) => `${n + 1}. Question ${n + 1}?`).join(
			'\n'
		);
		const big = () => input({ before: `# Sheet\n${long}`, after: '# Sheet' });
		/** Answers exactly the R lines it was asked about, as the model would. */
		const answerAsked = (prompt: string, verdict = 'unsupported') => ({
			depends_on_sources: true,
			removed: [...prompt.matchAll(/^(R\d+): /gm)].map(([, id]) => ({
				id,
				quotes: [],
				verdict
			})),
			added: []
		});

		it('is checked in small calls side by side, and every line comes back once, in order', async () => {
			const asked: number[] = [];
			const check = createDocumentDraftCheckerV1(async ({ userPrompt }) => {
				asked.push([...userPrompt.matchAll(/^R\d+: /gm)].length);
				return answerAsked(userPrompt);
			});
			const result = await check(big());
			const per = DOCUMENT_DRAFT_CHECK_LIMITS.lines_per_call;
			expect(asked.sort((a, b) => b - a)).toEqual([per, per, 3]);
			expect(result.removed.map((line) => line.text)).toEqual(
				Array.from({ length: count }, (_, n) => `Question ${n + 1}?`)
			);
			expect(result.removed.every((line) => line.verdict === 'unsupported')).toBe(true);
		});

		it('fails as a whole when one call fails', async () => {
			let calls = 0;
			const check = createDocumentDraftCheckerV1(async ({ userPrompt }) => {
				calls += 1;
				if (calls === 2) throw new Error('provider down');
				return answerAsked(userPrompt);
			});
			await expect(check(big())).rejects.toThrow('provider down');
		});

		it('marks only the lines of an unreadable call as not checked', async () => {
			const check = createDocumentDraftCheckerV1(async ({ userPrompt }) =>
				userPrompt.includes('R1: ') ? 'not json' : answerAsked(userPrompt, 'structure')
			);
			const result = await check(big());
			const per = DOCUMENT_DRAFT_CHECK_LIMITS.lines_per_call;
			expect(result.removed.slice(0, per).every((line) => line.verdict === 'unchecked')).toBe(
				true
			);
			expect(result.removed.slice(per).every((line) => line.verdict === 'structure')).toBe(
				true
			);
			expect(result.verdict).toBe('look');
		});
	});

	it('does not show the checker the reasons the drafter gave', async () => {
		const complete = vi.fn(async (_: { systemPrompt: string; userPrompt: string }) =>
			answer([grewUp, certified])
		);
		await createDocumentDraftCheckerV1(complete)(
			input({ draftUnsure: ['SECRET-DRAFTER-NOTE'] })
		);
		expect(complete.mock.calls[0]![0].userPrompt).not.toContain('SECRET-DRAFTER-NOTE');
		expect(complete.mock.calls[0]![0].userPrompt).toContain('R2: What year did you certify?');
	});
});
