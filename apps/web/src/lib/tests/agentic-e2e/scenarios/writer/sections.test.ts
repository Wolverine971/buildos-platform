// apps/web/src/lib/tests/agentic-e2e/scenarios/writer/sections.test.ts
import { describe, expect, it } from 'vitest';
import {
	appendedLines,
	changedSectionHeadings,
	containsExact,
	countExact,
	countWords,
	sameTextIgnoringSpacing,
	sectionBody,
	sectionChangeProblems,
	splitMarkdownSections,
	textOutsideTables
} from './sections';

const DOC = `# Title

Intro line.

## One
First body.
Second line.

## Two
- a
- b

### Three
Deep.`;

describe('splitMarkdownSections', () => {
	it('reads headings, levels and the exact text under each', () => {
		const { preamble, sections } = splitMarkdownSections(DOC);
		expect(preamble).toBe('');
		expect(sections).toEqual([
			{ heading: 'Title', level: 1, body: 'Intro line.' },
			{ heading: 'One', level: 2, body: 'First body.\nSecond line.' },
			{ heading: 'Two', level: 2, body: '- a\n- b' },
			{ heading: 'Three', level: 3, body: 'Deep.' }
		]);
		expect(splitMarkdownSections('Loose text.\n\n## A\nx').preamble).toBe('Loose text.');
	});

	it('treats blank lines between sections as spacing, and everything else as content', () => {
		const spaced = DOC.replace('## Two\n- a', '\n\n## Two\n\n- a') + '\n\n';
		expect(sectionChangeProblems(DOC, spaced, [])).toEqual([]);
		expect(sectionBody(DOC, 'Two')).toBe('- a\n- b');
		expect(sectionBody(DOC, 'Missing')).toBeNull();
		expect(sectionBody(`${DOC}\n\n## One\nagain`, 'One')).toBeNull();
	});
});

describe('sectionChangeProblems', () => {
	it('allows a change only inside the named section', () => {
		const edited = DOC.replace('First body.\nSecond line.', 'A new first body.');
		expect(sectionChangeProblems(DOC, edited, ['One'])).toEqual([]);
		expect(changedSectionHeadings(DOC, edited)).toEqual(['One']);
		const problems = sectionChangeProblems(DOC, edited, ['Two']);
		expect(problems).toHaveLength(1);
		expect(problems[0]).toContain('"One" was not asked for and changed');
	});

	it('catches one changed character, a trailing space and a curled apostrophe elsewhere', () => {
		for (const [from, to] of [
			['Deep.', 'Deep'],
			['- b', '- b '],
			['Intro line.', 'Intro line!']
		] as const) {
			expect(sectionChangeProblems(DOC, DOC.replace(from, to), ['One'])).toHaveLength(1);
		}
		const quoted = "## A\nIt's here.\n\n## B\nx";
		expect(sectionChangeProblems(quoted, quoted.replace("It's", 'It’s'), ['B'])).toHaveLength(
			1
		);
	});

	it('catches headings that were lost, added, renamed or moved', () => {
		// A plain-text paste of the whole script wiped every heading for the writer.
		const flat = 'Title\n\nIntro line.\n\nFirst body.\nSecond line.\n\n- a\n- b\n\nDeep.';
		expect(sectionChangeProblems(DOC, flat, ['One'])[0]).toContain('the headings changed');
		expect(sectionChangeProblems(DOC, `${DOC}\n\n## Four\nnew`, ['One'])[0]).toContain(
			'the headings changed'
		);
		expect(
			sectionChangeProblems(DOC, DOC.replace('## Two', '## Second'), ['One'])[0]
		).toContain('the headings changed');
		expect(sectionChangeProblems(DOC, DOC.replace('### Three', '## Three'), ['One'])).toEqual([
			'"Three" changed heading level'
		]);
		expect(sectionChangeProblems('Lead.\n\n## A\nx', 'Changed.\n\n## A\nx', ['A'])).toEqual([
			'the text before the first heading changed'
		]);
	});
});

describe('exact text helpers', () => {
	it('compares words exactly while ignoring line wrapping', () => {
		expect(sameTextIgnoringSpacing('One two\nthree.', '  One  two three. ')).toBe(true);
		expect(sameTextIgnoringSpacing('One two three.', 'One two three')).toBe(false);
		expect(sameTextIgnoringSpacing('One two three.', 'one two three.')).toBe(false);
		expect(containsExact('He said: *The log\nshows water.*', 'The log shows water')).toBe(true);
		expect(containsExact('The log showed water.', 'The log shows water')).toBe(false);
		expect(countExact('a b. a  b. a\nb.', 'a b.')).toBe(3);
		expect(countExact('abc', '')).toBe(0);
	});

	it('counts the words a person would count', () => {
		expect(countWords('BuildOS is free right now.')).toBe(5);
		expect(countWords('- **Free** today\n- $20 later | maybe')).toBe(5);
		expect(countWords('  \n ')).toBe(0);
	});

	it('takes table rows out of a reply and keeps the prose', () => {
		const reply =
			'Here it is.\n\n| Field | Value |\n| --- | --- |\n| Who | Pell |\n\nTwo closing lines.';
		expect(textOutsideTables(reply)).toBe('Here it is.\n\n\nTwo closing lines.');
	});

	it('reads what a list gained, and refuses when an old line changed', () => {
		const before = '- one\n- two';
		expect(appendedLines(before, '- one\n- two\n- three')).toEqual(['- three']);
		expect(appendedLines(before, '- one\n- two\n\n- three\n')).toEqual(['- three']);
		expect(appendedLines(before, before)).toEqual([]);
		expect(appendedLines(before, '- one\n- three\n- two')).toBeNull();
		expect(appendedLines(before, '- two\n- one\n- three')).toBeNull();
		expect(appendedLines(before, '- one')).toBeNull();
	});
});
