// apps/web/src/lib/services/agentic-chat-v2/saved-texts/part-cutter.test.ts
import { describe, expect, it } from 'vitest';
import {
	CHAT_SAVED_TEXT_MIN_CHARS,
	CHAT_SAVED_TEXT_PART_MAX_CHARS,
	CHAT_SAVED_TEXT_PART_TITLE_MAX_CHARS,
	isChatSavedTextCandidate,
	type ChatSavedTextPartV1
} from '@buildos/shared-types';
import {
	formatChatDocumentBlock,
	formatChatPdfPageMark,
	parseChatPdfPageMark
} from '$lib/utils/chat-document-text';
import { formatChatPdfBlock } from '$lib/utils/chat-pdf-attach';
import { cutSavedTextParts } from './part-cutter';

/** Fictional field notes, about 300 characters a paragraph. */
function paragraph(index: number): string {
	return `Paragraph ${index}. The harbor log for the Quillmere breakwater lists the night crew, the tide tables, and the count of granite blocks moved after the storm. Ada Fenwick kept the ledger and Tomas Reyes checked it twice before the council meeting on the third of March, adding notes on cost.`;
}

function expectValidParts(content: string, parts: ChatSavedTextPartV1[]) {
	expect(parts.length).toBeGreaterThanOrEqual(1);
	expect(parts[0]!.start).toBe(0);
	expect(parts.at(-1)!.end).toBe(content.length);
	parts.forEach((part, index) => {
		expect(part.n).toBe(index + 1);
		expect(part.end - part.start).toBeLessThanOrEqual(CHAT_SAVED_TEXT_PART_MAX_CHARS);
		expect(part.title.length).toBeLessThanOrEqual(CHAT_SAVED_TEXT_PART_TITLE_MAX_CHARS);
		expect(part.title).not.toContain('\n');
		if (index > 0) expect(part.start).toBe(parts[index - 1]!.end);
		if (content.length > 0) expect(part.end).toBeGreaterThan(part.start);
	});
	expect(parts.map((part) => content.slice(part.start, part.end)).join('')).toBe(content);
}

const headingNotes = [
	'# Episode 3 field notes',
	'',
	paragraph(1),
	'',
	'## Who counted the blocks',
	'',
	paragraph(2),
	'',
	'## The repair estimate',
	'',
	paragraph(3),
	'',
	paragraph(4),
	''
].join('\n');

const blankLineNotes = Array.from({ length: 70 }, (_, i) => paragraph(i + 1)).join('\n\n');

const attachedFiles = [
	'Here are the two files from the archive.',
	'',
	formatChatDocumentBlock({
		fileName: 'crew-roster.csv',
		kind: 'csv',
		text: Array.from({ length: 40 }, (_, i) => `row ${i},Crew member ${i},night shift`).join(
			'\n'
		),
		summary: '40 rows',
		truncated: false
	}),
	'',
	formatChatDocumentBlock({
		fileName: 'council-minutes.md',
		kind: 'markdown',
		text: [paragraph(5), paragraph(6), paragraph(7)].join('\n\n'),
		summary: '3 paragraphs',
		truncated: false
	})
].join('\n');

const pdfMessage = [
	'What does the survey say about the north wall?',
	'',
	formatChatPdfBlock({
		assetId: 'a1000000-0000-4000-8000-000000000001',
		name: 'breakwater-survey.pdf',
		keptIn: 'project',
		pageCount: 30,
		picturePages: 0,
		read: true,
		pages: Array.from({ length: 30 }, (_, i) => ({
			page_number: i + 1,
			picture_kind: 'none',
			text: [paragraph(i * 3), paragraph(i * 3 + 1), paragraph(i * 3 + 2)].join('\n')
		}))
	})
].join('\n');

const noBreaks = 'x'.repeat(20_000);

const ALL_CASES: Array<[string, string]> = [
	['heading notes', headingNotes],
	['blank-line notes', blankLineNotes],
	['two attached files', attachedFiles],
	['an attached PDF', pdfMessage],
	['one block with no breaks', noBreaks],
	['a short message', 'Just a short note.'],
	['carriage returns', blankLineNotes.replace(/\n/g, '\r\n')],
	[
		'an emoji at a hard cut',
		`${'y'.repeat(CHAT_SAVED_TEXT_PART_MAX_CHARS - 1)}😀${'z'.repeat(500)}`
	]
];

describe('isChatSavedTextCandidate', () => {
	it('is a size rule: 1,499 characters is not saved, 1,500 is', () => {
		expect(CHAT_SAVED_TEXT_MIN_CHARS).toBe(1_500);
		expect(isChatSavedTextCandidate('a'.repeat(1_499))).toBe(false);
		expect(isChatSavedTextCandidate('a'.repeat(1_500))).toBe(true);
		expect(isChatSavedTextCandidate(null)).toBe(false);
	});
});

describe('cutSavedTextParts', () => {
	it.each(ALL_CASES)(
		'covers %s in order, with no overlap and no part too long',
		(_name, text) => {
			expectValidParts(text, cutSavedTextParts(text));
		}
	);

	it('returns one empty part for empty text', () => {
		expect(cutSavedTextParts('')).toEqual([{ n: 1, start: 0, end: 0, title: '' }]);
	});

	it('cuts at headings when the outline finds two or more', () => {
		// A small part limit, so each section stands alone.
		const parts = cutSavedTextParts(headingNotes, { maxPartChars: 350 });
		expect(parts.map((part) => part.title)).toEqual([
			'Episode 3 field notes',
			'Who counted the blocks',
			'The repair estimate',
			// The last section holds two paragraphs, more than this small limit.
			'The repair estimate (continued)'
		]);
		expect(headingNotes.slice(parts[1]!.start).startsWith('## Who counted')).toBe(true);
	});

	it('packs short sections into one part titled by its first heading', () => {
		expect(cutSavedTextParts(headingNotes)).toEqual([
			{ n: 1, start: 0, end: headingNotes.length, title: 'Episode 3 field notes' }
		]);
	});

	it('packs 40 short headings into a handful of parts near the limit', () => {
		const text = Array.from(
			{ length: 40 },
			(_, i) =>
				`## Night ${i + 1} of the breakwater survey, with the crew list and tide notes\n\n${paragraph(i)}\n`
		).join('\n');
		expect(text.length).toBeGreaterThan(13_000);
		const parts = cutSavedTextParts(text);
		expectValidParts(text, parts);
		expect(parts.length).toBe(Math.ceil(text.length / CHAT_SAVED_TEXT_PART_MAX_CHARS));
		for (const part of parts.slice(0, -1)) {
			expect(part.end - part.start).toBeGreaterThan(CHAT_SAVED_TEXT_PART_MAX_CHARS - 500);
		}
		for (const part of parts) {
			// Each part starts at a heading and is titled by it, on one line, under 60.
			expect(text.slice(part.start).startsWith('## Night ')).toBe(true);
			expect(part.title.startsWith('Night ')).toBe(true);
			expect(part.title).not.toContain('\n');
			expect(part.title.length).toBeLessThanOrEqual(CHAT_SAVED_TEXT_PART_TITLE_MAX_CHARS);
		}
	});

	it('does not cut at a single heading', () => {
		const text = `# Only one heading\n\n${paragraph(1)}\n\n${paragraph(2)}`;
		expect(cutSavedTextParts(text)).toEqual([
			{
				n: 1,
				start: 0,
				end: text.length,
				title: 'Only one heading Paragraph 1. The harbor log for the...'
			}
		]);
	});

	it('keeps a text under the part limit whole when it has no structure', () => {
		const text = Array.from({ length: 10 }, (_, i) => paragraph(i)).join('\n\n');
		const parts = cutSavedTextParts(text);
		expect(parts).toHaveLength(1);
		expect(parts[0]!.title).toBe('Paragraph 0. The harbor log for the Quillmere breakwater...');
	});

	it('cuts a long unstructured text at blank lines', () => {
		const parts = cutSavedTextParts(blankLineNotes);
		expect(parts.length).toBe(
			Math.ceil(blankLineNotes.length / CHAT_SAVED_TEXT_PART_MAX_CHARS)
		);
		for (const part of parts.slice(1)) {
			expect(blankLineNotes.slice(part.start - 2, part.start)).toBe('\n\n');
			expect(part.title.startsWith('Paragraph ')).toBe(true);
		}
	});

	it('cuts at attached-file labels and names each part by its file', () => {
		const parts = cutSavedTextParts(attachedFiles);
		expect(parts.map((part) => part.title)).toEqual(['crew-roster.csv', 'council-minutes.md']);
		// The short intro joins the first file's part instead of standing alone.
		expect(parts[0]!.start).toBe(0);
		expect(
			attachedFiles.slice(parts[1]!.start).startsWith('Attached file: council-minutes.md')
		).toBe(true);
	});

	it('names each part by its file when a typed line follows two attached files', () => {
		const typedAfter = `${attachedFiles}\n\nWhich crew members show up in both files?`;
		const parts = cutSavedTextParts(typedAfter);
		expectValidParts(typedAfter, parts);
		expect(parts.map((part) => part.title)).toEqual(['crew-roster.csv', 'council-minutes.md']);
		expect(typedAfter.slice(parts[1]!.start, parts[1]!.end)).toContain(
			'Which crew members show up in both files?'
		);
	});

	it('cuts a PDF at its page marks and packs whole pages into each part', () => {
		const parts = cutSavedTextParts(pdfMessage);
		expect(parts.length).toBeGreaterThan(1);
		expect(parts[0]!.title).toMatch(/^breakwater-survey\.pdf, pages 1 to \d+$/);
		for (const part of parts.slice(1)) {
			const firstLine = pdfMessage.slice(part.start).split('\n')[0]!;
			expect(parseChatPdfPageMark(firstLine)).not.toBeNull();
			expect(part.title).toMatch(/^breakwater-survey\.pdf, pages? \d+( to \d+)?$/);
		}
	});

	it('reads back the page mark it writes', () => {
		expect(parseChatPdfPageMark(formatChatPdfPageMark(12))).toBe(12);
		expect(parseChatPdfPageMark('[Page 12] and more')).toBeNull();
	});

	it('hard-cuts one 20,000 character block with no breaks', () => {
		const parts = cutSavedTextParts(noBreaks);
		expect(parts.map((part) => part.end - part.start)).toEqual([8_000, 8_000, 4_000]);
	});

	it('never splits an emoji at a hard cut', () => {
		const text = ALL_CASES.find(([name]) => name === 'an emoji at a hard cut')![1];
		const parts = cutSavedTextParts(text);
		expect(parts[0]!.end).toBe(CHAT_SAVED_TEXT_PART_MAX_CHARS - 1);
		expect(text.slice(parts[1]!.start).startsWith('😀')).toBe(true);
	});
});
