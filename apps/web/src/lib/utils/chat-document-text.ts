// apps/web/src/lib/utils/chat-document-text.ts
/**
 * Reads a spreadsheet, CSV, Word or text file in the browser and returns its text, so a
 * chat message can carry it. Images keep their own upload path; this is for files whose
 * content is text. Nothing is uploaded or stored: the text goes into the message the
 * person sends, where they can see exactly what BuildOS will read.
 *
 * Why: the composer only took images, while people arrive with a task list in a
 * spreadsheet. .xlsx and .docx are zip archives of XML, read here with fflate (already a
 * dependency), so this adds no library. PDF needs a real parser and is not handled yet.
 *
 * The regexes below read OOXML, a fixed machine format, never free text.
 */

import { strFromU8, unzipSync } from 'fflate';

export const CHAT_DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;
/** Per file. A chat message may hold 100,000 characters in all. */
export const CHAT_DOCUMENT_MAX_CHARS = 30_000;
const MAX_UNZIPPED_ENTRY_BYTES = 40 * 1024 * 1024;
const MAX_SHEETS = 8;
const MAX_COLUMNS = 60;

/** File-picker filter for everything the composer reads as text. */
export const CHAT_DOCUMENT_ACCEPT =
	'.pdf,.csv,.tsv,.xlsx,.docx,.txt,.md,.markdown,.json,application/pdf,text/csv,text/tab-separated-values,text/plain,text/markdown,application/json,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export type ChatDocumentKind = 'csv' | 'tsv' | 'xlsx' | 'docx' | 'text' | 'markdown' | 'json';
/** Recognized, but not readable here. Each has a specific way out to tell the person. */
export type UnreadableDocumentKind = 'pdf' | 'xls' | 'doc';

export type ChatDocument = {
	fileName: string;
	kind: ChatDocumentKind;
	text: string;
	/** What the text holds, e.g. `sheet "Plan", 42 rows`. */
	summary: string;
	truncated: boolean;
};

const KIND_BY_EXTENSION: Record<string, ChatDocumentKind | UnreadableDocumentKind> = {
	csv: 'csv',
	tsv: 'tsv',
	xlsx: 'xlsx',
	docx: 'docx',
	txt: 'text',
	md: 'markdown',
	markdown: 'markdown',
	json: 'json',
	pdf: 'pdf',
	xls: 'xls',
	doc: 'doc'
};

const KIND_BY_MIME: Record<string, ChatDocumentKind | UnreadableDocumentKind> = {
	'text/csv': 'csv',
	'text/tab-separated-values': 'tsv',
	'text/plain': 'text',
	'text/markdown': 'markdown',
	'application/json': 'json',
	'application/pdf': 'pdf',
	'application/vnd.ms-excel': 'xls',
	'application/msword': 'doc',
	'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
	'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx'
};

/** The file's kind by extension first (browsers often leave the type blank), then by type. */
export function chatDocumentKind(file: {
	name?: string;
	type?: string;
}): ChatDocumentKind | UnreadableDocumentKind | null {
	const extension = /\.([a-z0-9]+)$/i.exec(file.name ?? '')?.[1]?.toLowerCase();
	if (extension && KIND_BY_EXTENSION[extension]) return KIND_BY_EXTENSION[extension];
	return KIND_BY_MIME[(file.type ?? '').toLowerCase()] ?? null;
}

export function isReadableChatDocumentKind(
	kind: ChatDocumentKind | UnreadableDocumentKind | null
): kind is ChatDocumentKind {
	return kind !== null && kind !== 'pdf' && kind !== 'xls' && kind !== 'doc';
}

/** What to tell someone whose file can't be read here. */
export function unreadableDocumentMessage(kind: UnreadableDocumentKind, fileName: string): string {
	const name = fileName || 'That file';
	if (kind === 'pdf')
		return `${name}: a PDF is saved to your files and read there, not here. Attach it from the chat's attach button.`;
	if (kind === 'xls') return `${name}: save it as .xlsx or CSV, then attach it again.`;
	return `${name}: save it as .docx, then attach it again.`;
}

const XML_ENTITIES: Record<string, string> = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'"
};

function decodeXml(value: string): string {
	return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
		if (entity[0] !== '#') return XML_ENTITIES[entity.toLowerCase()] ?? match;
		const code =
			entity[1]?.toLowerCase() === 'x'
				? parseInt(entity.slice(2), 16)
				: parseInt(entity.slice(1), 10);
		return Number.isFinite(code) && code > 0 && code <= 0x10ffff
			? String.fromCodePoint(code)
			: match;
	});
}

function attribute(tag: string, name: string): string | null {
	const match = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag);
	return match ? decodeXml(match[1] ?? '') : null;
}

/** All `<t>` runs inside a string item, without the phonetic guide text some files carry. */
function textRuns(xml: string): string {
	const visible = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
	let text = '';
	for (const run of visible.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) text += run[1] ?? '';
	return decodeXml(text);
}

function unzipEntries(bytes: Uint8Array, wanted: (name: string) => boolean) {
	return unzipSync(bytes, {
		filter: (entry) => wanted(entry.name) && entry.originalSize <= MAX_UNZIPPED_ENTRY_BYTES
	});
}

function entryText(entries: Record<string, Uint8Array>, name: string): string {
	const entry = entries[name];
	return entry ? strFromU8(entry) : '';
}

// Built-in Excel number formats that are dates or times.
const BUILTIN_DATE_FORMATS = new Set([
	14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51,
	52, 53, 54, 55, 56, 57, 58
]);

function isDateFormatCode(code: string): boolean {
	// Drop quoted literals, [bracketed] sections and escaped characters, then look for
	// date/time letters. "General" and number masks have none.
	const bare = code
		.replace(/"[^"]*"/g, '')
		.replace(/\[[^\]]*\]/g, '')
		.replace(/\\./g, '');
	return /[dmyhs]/i.test(bare);
}

/** For each cell style index: does it format a number as a date? */
function dateStyleFlags(stylesXml: string): boolean[] {
	const custom = new Map<number, boolean>();
	for (const format of stylesXml.matchAll(/<numFmt\b([^>]*)\/?>/g)) {
		const id = Number(attribute(format[1] ?? '', 'numFmtId'));
		const code = attribute(format[1] ?? '', 'formatCode') ?? '';
		if (Number.isFinite(id)) custom.set(id, isDateFormatCode(code));
	}
	const cellXfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(stylesXml)?.[1] ?? '';
	const flags: boolean[] = [];
	for (const xf of cellXfs.matchAll(/<xf\b([^>]*?)\/?>/g)) {
		const id = Number(attribute(xf[1] ?? '', 'numFmtId') ?? 0);
		flags.push(custom.get(id) ?? BUILTIN_DATE_FORMATS.has(id));
	}
	return flags;
}

function pad(value: number): string {
	return String(value).padStart(2, '0');
}

/** Excel stores dates as a day count. 1900 system: day 0 is 1899-12-30. */
function serialToDateText(serial: number, date1904: boolean): string {
	const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
	const date = new Date(epoch + Math.round(serial * 86_400_000));
	if (Number.isNaN(date.getTime())) return String(serial);
	const day = `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
	const time = `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
	if (serial < 1) return time;
	return Number.isInteger(serial) ? day : `${day} ${time}`;
}

function columnIndex(letters: string): number {
	let index = 0;
	for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
	return index - 1;
}

function numberText(raw: string): string {
	const value = Number(raw);
	// Trim binary float noise (0.30000000000000004) without touching ordinary numbers.
	return Number.isFinite(value) ? String(parseFloat(value.toPrecision(15))) : raw;
}

function sheetRows(
	sheetXml: string,
	sharedStrings: string[],
	dateStyles: boolean[],
	date1904: boolean,
	omissions: Set<string>
): string[][] {
	const rows: string[][] = [];
	for (const rowMatch of sheetXml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
		const rowNumber = Number(attribute(rowMatch[1] ?? '', 'r'));
		const rowIndex = Number.isInteger(rowNumber) && rowNumber > 0 ? rowNumber - 1 : rows.length;
		const cells: string[] = [];
		let nextColumn = 0;
		for (const cell of (rowMatch[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
			const attributes = cell[1] ?? '';
			const body = cell[2] ?? '';
			const reference = /^([A-Z]+)\d+$/.exec(attribute(attributes, 'r') ?? '');
			const column = reference ? columnIndex(reference[1] ?? 'A') : nextColumn;
			nextColumn = column + 1;
			if (column >= MAX_COLUMNS) {
				if (/<(?:v|t)\b[^>]*>[^<]/.test(body))
					omissions.add(`first ${MAX_COLUMNS} columns only`);
				continue;
			}
			const type = attribute(attributes, 't');
			const raw = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body)?.[1];
			let value = '';
			if (type === 'inlineStr') value = textRuns(body);
			else if (raw === undefined) value = '';
			else if (type === 's') value = sharedStrings[Number(raw)] ?? '';
			else if (type === 'b') value = raw === '1' ? 'TRUE' : 'FALSE';
			else if (type === 'str' || type === 'e') value = decodeXml(raw);
			else if (dateStyles[Number(attribute(attributes, 's') ?? -1)])
				value = serialToDateText(Number(raw), date1904);
			else value = numberText(raw);
			cells[column] = value;
		}
		while (rows.length < rowIndex) rows.push([]);
		rows[rowIndex] = Array.from(cells, (value) => value ?? '');
	}
	// Drop the blank rows Excel leaves at the end.
	while (rows.length && rows[rows.length - 1]?.every((value) => !value.trim())) rows.pop();
	return rows;
}

/** Reads visible worksheets, collecting preview limits for the attachment label. */
export function readXlsxSheets(
	bytes: Uint8Array,
	omissions = new Set<string>()
): Array<{ name: string; rows: string[][] }> {
	const entries = unzipEntries(
		bytes,
		(name) =>
			name === 'xl/workbook.xml' ||
			name === 'xl/_rels/workbook.xml.rels' ||
			name === 'xl/sharedStrings.xml' ||
			name === 'xl/styles.xml' ||
			name.startsWith('xl/worksheets/')
	);
	const workbook = entryText(entries, 'xl/workbook.xml');
	if (!workbook) throw new Error('not a spreadsheet');

	const targets = new Map<string, string>();
	for (const relation of entryText(entries, 'xl/_rels/workbook.xml.rels').matchAll(
		/<Relationship\b([^>]*)\/?>/g
	)) {
		const id = attribute(relation[1] ?? '', 'Id');
		const target = attribute(relation[1] ?? '', 'Target');
		if (id && target)
			targets.set(id, target.startsWith('/') ? target.slice(1) : `xl/${target}`);
	}
	const sharedStrings = Array.from(
		entryText(entries, 'xl/sharedStrings.xml').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g),
		(item) => textRuns(item[1] ?? '')
	);
	const dateStyles = dateStyleFlags(entryText(entries, 'xl/styles.xml'));
	const date1904 = /<workbookPr\b[^>]*\bdate1904="(?:1|true)"/.test(workbook);

	const sheets: Array<{ name: string; rows: string[][] }> = [];
	for (const sheet of workbook.matchAll(/<sheet\b([^>]*)\/?>/g)) {
		const tag = sheet[1] ?? '';
		const state = attribute(tag, 'state');
		if (state === 'hidden' || state === 'veryHidden') continue;
		const path = targets.get(attribute(tag, 'r:id') ?? '');
		if (!path?.startsWith('xl/worksheets/')) continue;
		if (sheets.length >= MAX_SHEETS) {
			omissions.add(`first ${MAX_SHEETS} worksheets only`);
			break;
		}
		const xml = entryText(entries, path);
		if (!xml) continue;
		const rows = sheetRows(xml, sharedStrings, dateStyles, date1904, omissions);
		if (rows.length) sheets.push({ name: attribute(tag, 'name') ?? 'Sheet', rows });
	}
	return sheets;
}

/** Reads the paragraphs of a .docx document as plain text. */
export function readDocxText(bytes: Uint8Array): string {
	const entries = unzipEntries(bytes, (name) => name === 'word/document.xml');
	const xml = entryText(entries, 'word/document.xml');
	if (!xml) throw new Error('not a document');
	const paragraphs: string[] = [];
	for (const paragraph of xml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)) {
		let text = '';
		for (const part of (paragraph[1] ?? '').matchAll(
			/<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:br\b[^>]*\/>/g
		)) {
			if (part[1] !== undefined) text += decodeXml(part[1]);
			else text += part[0].startsWith('<w:tab') ? '\t' : '\n';
		}
		paragraphs.push(text);
	}
	// Keep single blank lines between paragraphs, never runs of them.
	return paragraphs
		.join('\n')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}

function csvField(value: string): string {
	return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function rowsToCsv(rows: string[][]): string[] {
	return rows.map((row) => row.map(csvField).join(','));
}

/** Keep whole records when possible. Disclose a partial first record if it alone exceeds the budget. */
function previewLines(lines: string[], budget: number, unit: 'row' | 'line') {
	const kept: string[] = [];
	let used = 0;
	for (const line of lines) {
		const cost = line.length + (kept.length ? 1 : 0);
		if (used + cost > budget) break;
		kept.push(line);
		used += cost;
	}
	if (!kept.length && lines.length)
		return {
			text: `${lines[0]!.slice(0, budget)}\n(first ${unit} is partial, ${plural(lines.length, unit)} total)`,
			truncated: true
		};
	const truncated = kept.length < lines.length;
	const note = truncated
		? `\n(first ${plural(kept.length, unit)} of ${lines.length.toLocaleString('en-US')})`
		: '';
	return { text: kept.join('\n') + note, truncated };
}

function plural(count: number, noun: string): string {
	return `${count.toLocaleString('en-US')} ${noun}${count === 1 ? '' : 's'}`;
}

function spreadsheetDocument(
	fileName: string,
	sheets: Array<{ name: string; rows: string[][] }>,
	omissions: Set<string>
): ChatDocument {
	if (!sheets.length) throw new Error('empty spreadsheet');
	const parts: string[] = [];
	const summaries: string[] = [];
	let remaining = CHAT_DOCUMENT_MAX_CHARS;
	let truncated = omissions.size > 0;
	for (const sheet of sheets) {
		if (remaining <= 200) {
			truncated = true;
			break;
		}
		const lines = rowsToCsv(sheet.rows);
		const heading = sheets.length > 1 ? `# Sheet: ${sheet.name}\n` : '';
		const preview = previewLines(lines, remaining - heading.length - 80, 'row');
		if (preview.truncated) truncated = true;
		const part = heading + preview.text;
		parts.push(part);
		remaining -= part.length + 2;
		summaries.push(`sheet "${sheet.name}", ${plural(lines.length, 'row')}`);
	}
	return {
		fileName,
		kind: 'xlsx',
		text: parts.join('\n\n'),
		summary: [...summaries, ...omissions].join('; '),
		truncated
	};
}

/** Preserve the original field spelling and delimiters, including newlines inside quoted fields. */
function delimitedRecords(text: string, kind: 'csv' | 'tsv'): string[] {
	if (!text.includes('"')) return text.split('\n');
	const records: string[] = [];
	let start = 0;
	let quoted = false;
	let fieldStart = true;
	for (let i = 0; i < text.length; i++) {
		const char = text[i];
		if (quoted) {
			if (char === '"') {
				if (text[i + 1] === '"') i++;
				else quoted = false;
			}
		} else if (char === '\n') {
			records.push(text.slice(start, i));
			start = i + 1;
			fieldStart = true;
		} else {
			if (fieldStart && char === '"') quoted = true;
			fieldStart = kind === 'tsv' ? char === '\t' : char === ',' || char === ';';
		}
	}
	records.push(text.slice(start));
	return records;
}

function textDocument(fileName: string, kind: ChatDocumentKind, raw: string): ChatDocument {
	const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
	if (!normalized.trim()) throw new Error('empty file');
	const tabular = kind === 'csv' || kind === 'tsv';
	const lines = tabular
		? delimitedRecords(normalized.replace(/\n+$/, ''), kind)
		: normalized.trim().split('\n');
	const unit = tabular ? 'row' : 'line';
	const preview = previewLines(lines, CHAT_DOCUMENT_MAX_CHARS, unit);
	return {
		fileName,
		kind,
		text: preview.text,
		summary: plural(lines.length, unit),
		truncated: preview.truncated
	};
}

/**
 * Reads one file into text. Throws an Error whose message is fit to show the person
 * when the file is too large, empty, or not what its name says.
 */
export async function readChatDocument(file: File): Promise<ChatDocument> {
	const fileName = file.name || 'file';
	const kind = chatDocumentKind(file);
	if (!isReadableChatDocumentKind(kind)) {
		throw new Error(
			kind ? unreadableDocumentMessage(kind, fileName) : `${fileName} can't be read here.`
		);
	}
	if (file.size > CHAT_DOCUMENT_MAX_BYTES) {
		throw new Error(`${fileName} is over the 10 MB limit.`);
	}
	try {
		if (kind === 'xlsx') {
			const omissions = new Set<string>();
			const sheets = readXlsxSheets(new Uint8Array(await file.arrayBuffer()), omissions);
			return spreadsheetDocument(fileName, sheets, omissions);
		}
		if (kind === 'docx') {
			return textDocument(
				fileName,
				'docx',
				readDocxText(new Uint8Array(await file.arrayBuffer()))
			);
		}
		const bytes = new Uint8Array(await file.arrayBuffer());
		// Excel's Unicode Text export writes UTF-16 with a byte-order mark.
		let encoding = 'utf-8';
		if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = 'utf-16le';
		if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = 'utf-16be';
		return textDocument(fileName, kind, new TextDecoder(encoding).decode(bytes));
	} catch {
		throw new Error(
			`${fileName} couldn't be read. Check that it opens on your computer, or paste its contents instead.`
		);
	}
}

const FENCE_LANGUAGE: Record<ChatDocumentKind, string> = {
	csv: 'csv',
	tsv: 'tsv',
	xlsx: 'csv',
	docx: 'text',
	text: 'text',
	markdown: 'markdown',
	json: 'json'
};

/**
 * How every attached-file label line starts (spreadsheets, Word, text, and PDFs). The chat
 * reads it back to cut a long message into parts at file boundaries (tasker 178), so it is
 * defined once here.
 */
export const CHAT_ATTACHED_FILE_LABEL_PREFIX = 'Attached file: ';

/** The line that starts each PDF page's text inside an attached PDF block. */
export function formatChatPdfPageMark(pageNumber: number): string {
	return `[Page ${pageNumber}]`;
}

/**
 * Reads back a whole line written by `formatChatPdfPageMark`. A format BuildOS writes
 * itself, never free text. Returns the page number, or null.
 */
export function parseChatPdfPageMark(line: string): number | null {
	const match = /^\[Page (\d{1,5})\]$/.exec(line);
	return match ? Number(match[1]) : null;
}

/** The block that goes into the message: a one-line label, then the content, fenced. */
export function formatChatDocumentBlock(document: ChatDocument): string {
	// A longer fence when the content itself contains one.
	const fence = document.text.includes('```') ? '~~~~' : '```';
	const label = `${CHAT_ATTACHED_FILE_LABEL_PREFIX}${document.fileName} (${document.summary}${document.truncated ? ', shortened to fit' : ''})`;
	return `${label}\n${fence}${FENCE_LANGUAGE[document.kind]}\n${document.text}\n${fence}`;
}
