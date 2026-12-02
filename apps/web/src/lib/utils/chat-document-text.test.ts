// apps/web/src/lib/utils/chat-document-text.test.ts
import { describe, expect, it } from 'vitest';
import { strToU8, unzipSync, zipSync } from 'fflate';
import {
	CHAT_DOCUMENT_MAX_CHARS,
	chatDocumentKind,
	formatChatDocumentBlock,
	isReadableChatDocumentKind,
	readChatDocument,
	readDocxText,
	readXlsxSheets
} from './chat-document-text';

// A workbook the way Excel writes one: shared strings, a date-formatted column (built-in
// format 14 and a custom dd/mm/yyyy), a skipped cell, an inline string, and a hidden sheet.
function workbook(): Uint8Array {
	return zipSync({
		'xl/workbook.xml': strToU8(
			`<workbook><workbookPr/><sheets>` +
				`<sheet name="Plan &amp; dates" sheetId="1" r:id="rId1"/>` +
				`<sheet name="Scratch" sheetId="2" state="hidden" r:id="rId2"/>` +
				`</sheets></workbook>`
		),
		'xl/_rels/workbook.xml.rels': strToU8(
			`<Relationships>` +
				`<Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/>` +
				`<Relationship Id="rId2" Type="x" Target="worksheets/sheet2.xml"/>` +
				`</Relationships>`
		),
		'xl/sharedStrings.xml': strToU8(
			`<sst><si><t>Milestone</t></si><si><t>Stop date</t></si><si><t>Hours</t></si>` +
				`<si><r><t>Period 1, </t></r><r><t>minor</t></r></si><si><t>Notes</t></si></sst>`
		),
		'xl/styles.xml': strToU8(
			`<styleSheet><numFmts><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/>` +
				`<numFmt numFmtId="165" formatCode="#,##0.00\\ &quot;days&quot;"/></numFmts>` +
				`<cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="165"/></cellXfs>` +
				`</styleSheet>`
		),
		'xl/worksheets/sheet1.xml': strToU8(
			`<worksheet><sheetData>` +
				`<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>4</v></c></row>` +
				// 46103 = 2026-03-22 in the 1900 date system
				`<row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2" s="1"><v>46103</v></c><c r="C2"><v>8250</v></c><c r="D2" t="inlineStr"><is><t>say "hi"</t></is></c></row>` +
				// B is skipped; C carries float noise; D is a "days" number format, not a date
				`<row r="3"><c r="A3" t="str"><v>COD</v></c><c r="C3"><v>0.30000000000000004</v></c><c r="D3" s="3"><v>415</v></c></row>` +
				`<row r="4"><c r="A4" s="2"><v>46054</v></c><c r="B4" t="b"><v>1</v></c></row>` +
				`<row r="5"><c r="A5" s="1"/></row>` +
				`</sheetData></worksheet>`
		),
		'xl/worksheets/sheet2.xml': strToU8(
			`<worksheet><sheetData><row r="1"><c r="A1"><v>999</v></c></row></sheetData></worksheet>`
		)
	});
}

describe('readXlsxSheets', () => {
	it('reads strings, dates, numbers and gaps, and leaves hidden sheets out', () => {
		expect(readXlsxSheets(workbook())).toEqual([
			{
				name: 'Plan & dates',
				rows: [
					['Milestone', 'Stop date', 'Hours', 'Notes'],
					['Period 1, minor', '2026-03-22', '8250', 'say "hi"'],
					['COD', '', '0.3', '415'],
					['2026-02-01', 'TRUE']
				]
			}
		]);
	});

	it('rejects a file that is not a workbook', () => {
		expect(() => readXlsxSheets(zipSync({ 'hello.txt': strToU8('hi') }))).toThrow();
	});
});

describe('readDocxText', () => {
	it('joins runs into paragraphs and keeps tabs and line breaks', () => {
		const docx = zipSync({
			'word/document.xml': strToU8(
				`<w:document><w:body>` +
					`<w:p><w:r><w:t>Launch </w:t></w:r><w:r><w:t xml:space="preserve">plan &amp; budget</w:t></w:r></w:p>` +
					`<w:p></w:p><w:p></w:p><w:p></w:p>` +
					`<w:p><w:r><w:t>Owner</w:t><w:tab/><w:t>Sam</w:t><w:br/><w:t>Due Friday</w:t></w:r></w:p>` +
					`</w:body></w:document>`
			)
		});
		expect(readDocxText(docx)).toBe('Launch plan & budget\n\nOwner\tSam\nDue Friday');
	});
});

describe('chatDocumentKind', () => {
	it('goes by the extension, then by the type', () => {
		expect(chatDocumentKind({ name: 'Tasks.XLSX', type: '' })).toBe('xlsx');
		expect(chatDocumentKind({ name: 'export', type: 'text/csv' })).toBe('csv');
		expect(chatDocumentKind({ name: 'notes.md', type: 'application/octet-stream' })).toBe(
			'markdown'
		);
		expect(chatDocumentKind({ name: 'photo.heic', type: 'image/heic' })).toBeNull();
	});

	it('knows the kinds it cannot read', () => {
		for (const name of ['contract.pdf', 'old.xls', 'old.doc']) {
			const kind = chatDocumentKind({ name, type: '' });
			expect(kind).not.toBeNull();
			expect(isReadableChatDocumentKind(kind)).toBe(false);
		}
	});
});

describe('readChatDocument', () => {
	it('turns a workbook into a labelled CSV block', async () => {
		// A copy, because File takes bytes backed by a plain ArrayBuffer and fflate's return
		// type also allows a shared one.
		const file = new File([new Uint8Array(workbook())], 'outages.xlsx');
		const document = await readChatDocument(file);
		expect(document.summary).toBe('sheet "Plan & dates", 4 rows');
		expect(document.truncated).toBe(false);
		expect(formatChatDocumentBlock(document)).toBe(
			[
				'Attached file: outages.xlsx (sheet "Plan & dates", 4 rows)',
				'```csv',
				'Milestone,Stop date,Hours,Notes',
				'"Period 1, minor",2026-03-22,8250,"say ""hi"""',
				'COD,,0.3,415',
				'2026-02-01,TRUE',
				'```'
			].join('\n')
		);
	});

	it('keeps whole rows and says how many it left out when a file is too long', async () => {
		const row = 'task,owner,2026-03-01,' + 'x'.repeat(78);
		expect(row).toHaveLength(100);
		const rowCount = 1000;
		const file = new File([Array(rowCount).fill(row).join('\r\n')], 'big.csv');
		const document = await readChatDocument(file);
		expect(document.truncated).toBe(true);
		expect(document.summary).toBe('1,000 rows');
		const lines = document.text.split('\n');
		const kept = lines.length - 1;
		// 101 characters per kept row (row + newline) must fit the budget, and one more must not.
		expect(kept * 101).toBeLessThanOrEqual(CHAT_DOCUMENT_MAX_CHARS);
		expect((kept + 1) * 101).toBeGreaterThan(CHAT_DOCUMENT_MAX_CHARS);
		expect(lines.slice(0, kept).every((line) => line === row)).toBe(true);
		expect(lines[kept]).toBe(`(first ${kept} rows of 1,000)`);
		expect(formatChatDocumentBlock(document)).toContain('1,000 rows, shortened to fit');
	});

	it('uses a longer fence when the text already contains one', async () => {
		const file = new File(['# Notes\n```js\nrun()\n```'], 'notes.md');
		const block = formatChatDocumentBlock(await readChatDocument(file));
		expect(block.split('\n')[1]).toBe('~~~~markdown');
		expect(block.endsWith('\n~~~~')).toBe(true);
	});

	it('does not read a PDF in the browser: chat saves it as a file instead', async () => {
		await expect(readChatDocument(new File(['%PDF-1.7'], 'contract.pdf'))).rejects.toThrow(
			"contract.pdf: a PDF is saved to your files and read there, not here. Attach it from the chat's attach button."
		);
	});

	it('says so when a file named .xlsx is not a workbook', async () => {
		await expect(readChatDocument(new File(['not a zip'], 'broken.xlsx'))).rejects.toThrow(
			"broken.xlsx couldn't be read."
		);
	});

	it('refuses an empty file', async () => {
		await expect(readChatDocument(new File(['  \n '], 'empty.txt'))).rejects.toThrow(
			"empty.txt couldn't be read."
		);
	});
});

describe('spreadsheet import fidelity', () => {
	it.each([true, false])(
		'decodes Unicode TSV and keeps empty edge cells (little endian %s)',
		async (littleEndian) => {
			const source = '\tDue\r\nRevisión\t\r\n';
			const bytes = new Uint8Array(2 + source.length * 2);
			bytes.set(littleEndian ? [0xff, 0xfe] : [0xfe, 0xff]);
			const view = new DataView(bytes.buffer);
			for (let index = 0; index < source.length; index++)
				view.setUint16(2 + index * 2, source.charCodeAt(index), littleEndian);
			const doc = await readChatDocument(new File([bytes], 'Plan.tsv'));
			expect(doc.text).toBe('\tDue\nRevisión\t');
			expect(doc.summary).toBe('2 rows');
		}
	);

	it('keeps a quoted multiline CSV record whole when the next record will not fit', async () => {
		const first = 'Task,Notes\nPlan,"First line\nsecond line"';
		const doc = await readChatDocument(
			new File(
				[first + '\nReview,"starts\n' + 'x'.repeat(CHAT_DOCUMENT_MAX_CHARS) + '"'],
				'Plan.csv'
			)
		);
		expect(doc.text).toBe(first + '\n(first 2 rows of 3)');
		expect(doc.summary).toBe('3 rows');
	});

	it('marks a single oversized first row as partial', async () => {
		const doc = await readChatDocument(
			new File(['x'.repeat(CHAT_DOCUMENT_MAX_CHARS + 20)], 'Plan.csv')
		);
		expect(doc.truncated).toBe(true);
		expect(formatChatDocumentBlock(doc)).toContain('shortened to fit');
		expect(doc.text).toContain('first row is partial');
	});

	it('keeps row positions after a self-closing empty Excel row', () => {
		const base = unzipSync(workbook());
		base['xl/worksheets/sheet1.xml'] = strToU8(
			'<worksheet><sheetData><row r="1"/><row r="2"><c r="A2" t="inlineStr"><is><t>Review</t></is></c></row></sheetData></worksheet>'
		);
		expect(readXlsxSheets(zipSync(base))[0]?.rows).toEqual([[], ['Review']]);
	});

	it('discloses excluded visible worksheets and populated columns in the attachment', async () => {
		const entries = unzipSync(workbook());
		const sheetIds = Array.from({ length: 9 }, (_, i) => i + 1);
		entries['xl/workbook.xml'] = strToU8(
			'<workbook><sheets>' +
				sheetIds
					.map((id) => `<sheet name="Schedule ${id}" sheetId="${id}" r:id="rId${id}"/>`)
					.join('') +
				'</sheets></workbook>'
		);
		entries['xl/_rels/workbook.xml.rels'] = strToU8(
			'<Relationships>' +
				sheetIds
					.map((id) => `<Relationship Id="rId${id}" Target="worksheets/sheet${id}.xml"/>`)
					.join('') +
				'</Relationships>'
		);
		for (const id of sheetIds)
			entries[`xl/worksheets/sheet${id}.xml`] = strToU8(
				'<worksheet><sheetData><row r="1"><c r="A1"><v>7</v></c><c r="BI1"><v>8</v></c></row></sheetData></worksheet>'
			);
		const doc = await readChatDocument(
			new File([new Uint8Array(zipSync(entries))], 'Plan.xlsx')
		);
		expect(doc.truncated).toBe(true);
		expect(doc.summary).toContain('first 8 worksheets');
		expect(doc.summary).toContain('first 60 columns');
	});
});
