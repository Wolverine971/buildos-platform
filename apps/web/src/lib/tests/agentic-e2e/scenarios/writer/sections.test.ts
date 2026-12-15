// apps/web/src/lib/tests/agentic-e2e/scenarios/writer/sections.test.ts
import { describe, expect, it } from 'vitest';
import {
	appendedLines,
	changedSectionHeadings,
	comparePlaces,
	containsExact,
	countExact,
	countWords,
	documentChangeReceipts,
	otherSectionsText,
	placeInDocumentTree,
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

	it('gives a document without one section, headings kept, for a grader to look details up in', () => {
		expect(otherSectionsText(DOC, 'Two')).toBe(
			'# Title\nIntro line.\n\n## One\nFirst body.\nSecond line.\n\n### Three\nDeep.'
		);
		expect(otherSectionsText(DOC, 'Two')).not.toContain('- a');
		// A heading with nothing under it (a title line) adds nothing.
		expect(otherSectionsText('# Title\n\n## One\nA.\n\n## Two\nB.', 'One')).toBe('## Two\nB.');
	});
});

describe('save receipts read from tool results', () => {
	// The shape of the document save in the first live trial of the writer battery.
	const save = {
		tool_name: 'update_onto_document',
		tool_category: 'ontology_action',
		gateway_op: 'onto.document.update',
		success: true,
		result: {
			document_change_status: 'changed',
			document_change: {
				document_id: 'doc-1',
				chars_before: 2171,
				chars_after: 2246,
				lines_added: 2,
				lines_removed: 1,
				hunks_truncated: false
			}
		}
	};

	it('reads the counts an assistant quotes back to the user', () => {
		expect(documentChangeReceipts([save])).toEqual([
			{
				tool: 'update_onto_document',
				document_id: 'doc-1',
				lines_added: 2,
				lines_removed: 1,
				characters_before: 2171,
				characters_after: 2246
			}
		]);
	});

	it('skips reads, failed saves and results with no receipt, and never invents a count', () => {
		expect(
			documentChangeReceipts([
				{ tool_name: 'read_document_section', success: true, result: { content: 'x' } },
				{ ...save, success: false },
				{ tool_name: 'approve_mutation_batch_review', success: true, result: null },
				{ tool_name: 'update_onto_document', success: true }
			])
		).toEqual([]);
		expect(
			documentChangeReceipts([{ ...save, result: { document_change: { lines_added: '2' } } }])
		).toEqual([
			{
				tool: 'update_onto_document',
				document_id: null,
				lines_added: null,
				lines_removed: null,
				characters_before: null,
				characters_after: null
			}
		]);
	});
});

describe('where a document sits in the project list', () => {
	const tree = [
		{ id: 'start-here', children: [] },
		{ id: 'folder', children: [{ id: 'a' }, { id: 'script', children: null }] },
		{ id: 'loose' }
	];

	it('finds the documents it is filed under and its position among its siblings', () => {
		expect(placeInDocumentTree(tree, 'loose')).toEqual({ parents: [], position: 2 });
		expect(placeInDocumentTree(tree, 'script')).toEqual({ parents: ['folder'], position: 1 });
		expect(placeInDocumentTree(tree, 'gone')).toBeNull();
	});

	it('calls a place changed only on two readings that differ', () => {
		const before = placeInDocumentTree(tree, 'script');
		expect(comparePlaces(before, { parents: ['folder'], position: 1 })).toBe('unchanged');
		expect(comparePlaces(before, { parents: [], position: 1 })).toBe('changed');
		expect(comparePlaces(before, { parents: ['folder'], position: 0 })).toBe('changed');
		// A missing reading is not evidence of a move.
		expect(comparePlaces(null, before)).toBe('not checked');
		expect(comparePlaces(before, null)).toBe('not checked');
		expect(comparePlaces(undefined, undefined)).toBe('not checked');
	});
});
