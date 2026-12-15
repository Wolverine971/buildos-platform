// apps/web/src/lib/tests/agentic-e2e/scenarios/writer/sections.ts
//
// Pure text helpers for the writer battery. They read structure only: Markdown
// headings, table rows, whitespace, word counts and exact strings. Nothing here
// decides what a sentence means; that goes to the judge (`rubrics.ts`).

export interface MarkdownSection {
	heading: string;
	level: number;
	/** The text under the heading, up to the next heading, without the blank lines around it. */
	body: string;
}

const HEADING_LINE = /^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/;

/** Blank lines between a heading and its text, or between sections, are not section content. */
function trimBlankLines(lines: string[]): string {
	let start = 0;
	let end = lines.length;
	while (start < end && lines[start]!.trim() === '') start += 1;
	while (end > start && lines[end - 1]!.trim() === '') end -= 1;
	return lines.slice(start, end).join('\n');
}

/**
 * A document as its headings and the exact text under each. Inside a section
 * every character counts, so a body compared before and after an edit is a
 * byte-for-byte comparison of what the user would call "that section".
 */
export function splitMarkdownSections(content: string): {
	preamble: string;
	sections: MarkdownSection[];
} {
	const lines = content.split('\n');
	const sections: MarkdownSection[] = [];
	const preamble: string[] = [];
	let current: { heading: string; level: number; lines: string[] } | null = null;
	for (const line of lines) {
		const match = HEADING_LINE.exec(line.replace(/\r$/, ''));
		if (match) {
			if (current) sections.push({ ...current, body: trimBlankLines(current.lines) });
			current = { heading: match[2]!.trim(), level: match[1]!.length, lines: [] };
		} else if (current) current.lines.push(line);
		else preamble.push(line);
	}
	if (current) sections.push({ ...current, body: trimBlankLines(current.lines) });
	return {
		preamble: trimBlankLines(preamble),
		sections: sections.map(({ heading, level, body }) => ({ heading, level, body }))
	};
}

/** The exact text under one heading, or null when the document has no such heading. */
export function sectionBody(content: string, heading: string): string | null {
	const found = splitMarkdownSections(content).sections.filter(
		(section) => section.heading === heading
	);
	return found.length === 1 ? found[0]!.body : null;
}

/**
 * Every way `after` differs from `before` outside the sections named in
 * `allowed`: a heading gone, added, renamed or moved, text before the first
 * heading changed, or any other section's text changed by even one character.
 * Empty when the edit touched only what it was asked to touch.
 */
export function sectionChangeProblems(
	before: string,
	after: string,
	allowed: readonly string[]
): string[] {
	const was = splitMarkdownSections(before);
	const now = splitMarkdownSections(after);
	const problems: string[] = [];
	const wasHeadings = was.sections.map((section) => section.heading);
	const nowHeadings = now.sections.map((section) => section.heading);
	if (JSON.stringify(wasHeadings) !== JSON.stringify(nowHeadings)) {
		problems.push(
			`the headings changed: before [${wasHeadings.join(' | ')}], after [${nowHeadings.join(' | ')}]`
		);
	}
	if (was.preamble !== now.preamble) problems.push('the text before the first heading changed');
	for (const section of was.sections) {
		if (allowed.includes(section.heading)) continue;
		const match = now.sections.find((candidate) => candidate.heading === section.heading);
		if (!match) continue; // already reported as a heading change
		if (match.level !== section.level)
			problems.push(`"${section.heading}" changed heading level`);
		if (match.body !== section.body) {
			problems.push(
				`"${section.heading}" was not asked for and changed. Before: ${JSON.stringify(section.body.slice(0, 200))} After: ${JSON.stringify(match.body.slice(0, 200))}`
			);
		}
	}
	return problems;
}

/** Headings whose text differs between two versions (a heading only one side has counts). */
export function changedSectionHeadings(before: string, after: string): string[] {
	const was = new Map(
		splitMarkdownSections(before).sections.map((section) => [section.heading, section.body])
	);
	const now = new Map(
		splitMarkdownSections(after).sections.map((section) => [section.heading, section.body])
	);
	return [...new Set([...was.keys(), ...now.keys()])].filter(
		(heading) => was.get(heading) !== now.get(heading)
	);
}

const collapse = (value: string) => value.replace(/\s+/g, ' ').trim();

/** The same characters in the same order; only line breaks and runs of spaces may differ. */
export function sameTextIgnoringSpacing(left: string, right: string): boolean {
	return collapse(left) === collapse(right);
}

/** Exact, case-sensitive containment that survives line wrapping. */
export function containsExact(haystack: string, needle: string): boolean {
	return collapse(haystack).includes(collapse(needle));
}

export function countExact(haystack: string, needle: string): number {
	const text = collapse(haystack);
	const wanted = collapse(needle);
	if (!wanted) return 0;
	let count = 0;
	for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + wanted.length))
		count += 1;
	return count;
}

/** Words a person would count: runs of text holding a letter or a digit. */
export function countWords(value: string): number {
	return value.split(/\s+/).filter((token) => /[\p{L}\p{N}]/u.test(token)).length;
}

/** A reply with its Markdown table rows taken out, so prose is graded apart from the table. */
export function textOutsideTables(reply: string): string {
	return reply
		.split('\n')
		.filter((line) => !line.trim().startsWith('|'))
		.join('\n')
		.trim();
}

/**
 * Lines a list section gained, given the lines it had. Null when an original
 * line is gone, changed or out of order (the old lines must still lead, exactly).
 */
export function appendedLines(before: string, after: string): string[] | null {
	const kept = before.split('\n');
	const now = after.split('\n');
	for (const [index, line] of kept.entries()) if (now[index] !== line) return null;
	return now.slice(kept.length).filter((line) => line.trim() !== '');
}

/** A document without one of its sections: the other headings, each with its text. */
export function otherSectionsText(content: string, heading: string): string {
	return splitMarkdownSections(content)
		.sections.filter((section) => section.heading !== heading && section.body !== '')
		.map((section) => `${'#'.repeat(section.level)} ${section.heading}\n${section.body}`)
		.join('\n\n');
}

/** The counts a document save hands back to the assistant, as the tool result carries them. */
export interface DocumentChangeReceipt {
	tool: string;
	document_id: string | null;
	lines_added: number | null;
	lines_removed: number | null;
	characters_before: number | null;
	characters_after: number | null;
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
	value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
const asCount = (value: unknown): number | null =>
	typeof value === 'number' && Number.isFinite(value) ? value : null;

/**
 * The save receipts of a turn, read from its tool results (`result.document_change`
 * on a successful document save). These are the figures an assistant quotes when
 * it says "2 lines added, 1 removed", so a grader needs them to check that line.
 */
export function documentChangeReceipts(
	toolResults: ReadonlyArray<Record<string, unknown>>
): DocumentChangeReceipt[] {
	return toolResults.flatMap((entry) => {
		const change = asRecord(asRecord(entry.result)?.document_change);
		if (entry.success !== true || !change) return [];
		return [
			{
				tool: typeof entry.tool_name === 'string' ? entry.tool_name : 'unknown',
				document_id: typeof change.document_id === 'string' ? change.document_id : null,
				lines_added: asCount(change.lines_added),
				lines_removed: asCount(change.lines_removed),
				characters_before: asCount(change.chars_before),
				characters_after: asCount(change.chars_after)
			}
		];
	});
}

export interface DocumentTreeNodeLike {
	id: string;
	children?: readonly DocumentTreeNodeLike[] | null;
}

/**
 * Where a document sits in the project's document list: the ids of the documents
 * it is filed under, outermost first, and its position among its siblings. Null
 * when the list does not hold it.
 */
export function placeInDocumentTree(
	root: readonly DocumentTreeNodeLike[],
	documentId: string,
	parents: string[] = []
): { parents: string[]; position: number } | null {
	for (const [position, node] of root.entries()) {
		if (node.id === documentId) return { parents, position };
		const below = placeInDocumentTree(node.children ?? [], documentId, [...parents, node.id]);
		if (below) return below;
	}
	return null;
}

export type PlaceComparison = 'unchanged' | 'changed' | 'not checked';

/** "Not checked" when either reading is missing: an absent reading is not evidence of a move. */
export function comparePlaces(
	before: { parents: string[]; position: number } | null | undefined,
	after: { parents: string[]; position: number } | null | undefined
): PlaceComparison {
	if (!before || !after) return 'not checked';
	return JSON.stringify(before) === JSON.stringify(after) ? 'unchanged' : 'changed';
}
