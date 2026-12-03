// packages/agentic-chat-runtime/src/tools/document-draft-repair.test.ts
import { describe, expect, it } from 'vitest';
import {
	draftDelta,
	type DocumentDraftCheckV1,
	type DraftCheckLineV1
} from './document-draft-checker';
import { combineDocumentDraftChecks, repairDraftByRestoring } from './document-draft-repair';

const BEFORE = `# Sam: questions

> Answer under each question.

## Background

1. Where did you grow up?

[Your answer here]

2. What were you into as a kid?

[Your answer here]

## Service

3. What year did you enlist?

[Your answer here]

4. What was your unit?

[Your answer here]

## Gear

5. What rifle do you run?

[Your answer here]

---

## Notes

Anything else.`;

const line = (
	text: string,
	verdict: DraftCheckLineV1['verdict'],
	ok: boolean
): DraftCheckLineV1 => ({
	text,
	verdict,
	why: '',
	quotes: [],
	ok
});
const check = (
	removed: DraftCheckLineV1[],
	added: DraftCheckLineV1[] = []
): DocumentDraftCheckV1 => ({
	verdict: 'look',
	reasons: [],
	removed,
	added
});
const PLACEHOLDER = line('[Your answer here]', 'structure', true);

describe('repairDraftByRestoring', () => {
	it('takes out only what the check backed up, and puts the rest back in place', () => {
		// The draft removed questions 1, 3, 4 and 5 and the Service and Gear headings.
		const after = `# Sam: questions

> Answer under each question.

## Background

1. What were you into as a kid?

[Your answer here]

---

## Notes

Anything else.`;
		const result = repairDraftByRestoring(
			BEFORE,
			after,
			check([
				line('Where did you grow up?', 'supported', true),
				PLACEHOLDER,
				line('## Service', 'structure', true),
				line('What year did you enlist?', 'supported', true),
				PLACEHOLDER,
				line('What was your unit?', 'sources_disagree', false),
				PLACEHOLDER,
				line('## Gear', 'structure', true),
				line('What rifle do you run?', 'unsupported', false),
				PLACEHOLDER
			])
		);
		expect(result?.content).toBe(`# Sam: questions

> Answer under each question.

## Background

1. What were you into as a kid?

[Your answer here]

## Service

2. What was your unit?

[Your answer here]

## Gear

3. What rifle do you run?

[Your answer here]

---

## Notes

Anything else.`);
		expect(result?.restored.map((entry) => entry.text)).toEqual([
			'What was your unit?',
			'What rifle do you run?'
		]);
		expect(result?.removed.map((entry) => entry.text)).toEqual([
			'Where did you grow up?',
			'What year did you enlist?'
		]);
	});

	it('drops a heading only when nothing is left under it', () => {
		const after = BEFORE.replace(
			'## Service\n\n3. What year did you enlist?\n\n[Your answer here]\n\n4. What was your unit?\n\n[Your answer here]\n\n',
			''
		);
		const result = repairDraftByRestoring(
			BEFORE,
			after,
			check([
				line('## Service', 'structure', true),
				line('What year did you enlist?', 'supported', true),
				PLACEHOLDER,
				line('What was your unit?', 'supported', true),
				PLACEHOLDER
			])
		);
		expect(result?.content).not.toContain('## Service');
		expect(result?.content).toContain('## Gear\n\n3. What rifle do you run?');
	});

	it('gives back the original when the check backed nothing up', () => {
		const result = repairDraftByRestoring(
			BEFORE,
			'# Sam: questions',
			check(
				BEFORE.split('\n')
					.filter((text) => text.trim() && text !== '# Sam: questions')
					.map((text) => line(text.replace(/^\d+\.\s+/, ''), 'unsupported', false))
			)
		);
		expect(result?.content).toBe(BEFORE);
	});

	it('keeps lists that start over at 1 starting over', () => {
		const before = '## A\n1. one\n2. two\n\n## B\n1. three\n2. four\n3. five';
		const result = repairDraftByRestoring(
			before,
			'## A\n1. two\n\n## B\n1. four\n2. five',
			check([line('one', 'supported', true), line('three', 'supported', true)])
		);
		expect(result?.content).toBe('## A\n1. two\n\n## B\n1. four\n2. five');
	});

	it('does not try when the draft added lines', () => {
		expect(
			repairDraftByRestoring(
				BEFORE,
				`${BEFORE}\n\nNew line.`,
				check([], [line('New line.', 'unsupported', false)])
			)
		).toBeNull();
	});
});

// Found by an independent review on 2026-12-03: each of these lost or changed a line the
// checks never let go.
describe('repairDraftByRestoring: what it must never do', () => {
	it('keeps a heading the check did not let go, even with nothing left under it', () => {
		const before = '# Plan\n\n## Open risks\n\n## Budget\n\n- Old number\n- Total';
		const result = repairDraftByRestoring(
			before,
			'# Plan\n\n## Budget\n\n- Total',
			check([
				line('## Open risks', 'unsupported', false),
				line('Old number', 'supported', true)
			])
		);
		expect(result?.content).toBe('# Plan\n\n## Open risks\n\n## Budget\n\n- Total');
		expect(result?.restored.map((entry) => entry.text)).toEqual(['## Open risks']);
	});

	it('keeps a question written as a heading unless the check backed it up', () => {
		const before =
			'### What is your revenue?\n_Answer:_\n\n### Who signs?\n_Answer:_\n\n### Team size?\n_Answer:_';
		const result = repairDraftByRestoring(
			before,
			'### Team size?\n_Answer:_',
			check([
				line('### What is your revenue?', 'unsupported', false),
				line('_Answer:_', 'structure', true),
				line('### Who signs?', 'supported', true)
			])
		);
		expect(result?.content).toBe(
			'### What is your revenue?\n_Answer:_\n\n### Team size?\n_Answer:_'
		);
		expect(result?.removed.map((entry) => entry.text)).toEqual(['### Who signs?']);
	});

	it('does not touch a draft that moved a line: that is not a pure removal', () => {
		const before = '- Who signs?\n- Budget?\n- Who signs?\n- Timeline?';
		const after = '- Budget?\n- Timeline?\n- Who signs?';
		expect(
			repairDraftByRestoring(before, after, check([line('Who signs?', 'supported', true)]))
		).toBeNull();
	});

	it('takes out exactly the copy the draft took out when a line appears twice', () => {
		const before = '- Who signs?\n- Budget?\n- Who signs?\n- Timeline?';
		const result = repairDraftByRestoring(
			before,
			'- Who signs?\n- Budget?\n- Timeline?',
			check([line('Who signs?', 'supported', true)])
		);
		expect(result?.content).toBe('- Who signs?\n- Budget?\n- Timeline?');
	});

	it('renumbers only the list that lost an item', () => {
		const before = '1. Budget?\n   1. Range?\n   2. Currency?\n2. Deadline?\n3. Team?';
		const nested = repairDraftByRestoring(
			before,
			'1. Budget?\n   1. Currency?\n2. Deadline?\n3. Team?',
			check([line('Range?', 'supported', true)])
		);
		expect(nested?.content).toBe('1. Budget?\n   1. Currency?\n2. Deadline?\n3. Team?');
		const top = repairDraftByRestoring(
			before,
			'1. Budget?\n   1. Range?\n   2. Currency?\n2. Team?',
			check([line('Deadline?', 'supported', true)])
		);
		expect(top?.content).toBe('1. Budget?\n   1. Range?\n   2. Currency?\n2. Team?');
	});

	it('leaves a year at the start of a line alone', () => {
		const before = '2022. Started\n2023. Founded in Ohio\n2024. Raised seed';
		const result = repairDraftByRestoring(
			before,
			'2022. Started\n2024. Raised seed',
			// The checker is shown the line as the document has it: a year is not a list number.
			check([
				line(
					draftDelta(before, '2022. Started\n2024. Raised seed').removed[0]!,
					'supported',
					true
				)
			])
		);
		expect(result?.content).toBe('2022. Started\n2024. Raised seed');
	});

	it('does not take lines out of a code block', () => {
		const before = 'Intro\n\n```\nline one\nline two\n```\n\nOutro';
		expect(
			repairDraftByRestoring(
				before,
				'Intro\n\nOutro',
				check([
					line('```', 'structure', true),
					line('line one', 'supported', true),
					line('line two', 'supported', true)
				])
			)
		).toBeNull();
	});

	it('changes no spacing except where a line went', () => {
		const before = '    indented first line\r\n\r\n\r\n\r\nKeep\r\n- Gone\r\n\r\nEnd\r\n';
		const result = repairDraftByRestoring(
			before,
			'    indented first line\n\nKeep\n\nEnd',
			check([line('Gone', 'supported', true)])
		);
		expect(result?.content).toBe('    indented first line\r\n\r\n\r\n\r\nKeep\r\n\r\nEnd\r\n');
	});

	it('keeps the final line break when the last line is the one that went', () => {
		const result = repairDraftByRestoring(
			'# Sheet\n\n1. Keep?\n2. Gone?\n',
			'# Sheet\n\n1. Keep?',
			check([line('Gone?', 'supported', true)])
		);
		expect(result?.content).toBe('# Sheet\n\n1. Keep?\n');
	});

	it('will not repair around a removed line the check never saw', () => {
		expect(
			repairDraftByRestoring('- a\n- b\n- c', '- c', check([line('a', 'supported', true)]))
		).toBeNull();
	});
});

describe('combineDocumentDraftChecks', () => {
	it('counts a line as backed up only when both checks backed it up', () => {
		const first = check([line('a', 'supported', true), line('b', 'supported', true)]);
		const second = check([line('a', 'supported', true), line('b', 'unsupported', false)]);
		const both = combineDocumentDraftChecks(first, second);
		expect(both?.removed.map((entry) => [entry.text, entry.ok, entry.verdict])).toEqual([
			['a', true, 'supported'],
			['b', false, 'unsupported']
		]);
		expect(combineDocumentDraftChecks(first, check([line('a', 'supported', true)]))).toBeNull();
	});
});
