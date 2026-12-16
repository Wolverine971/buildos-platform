// apps/web/src/lib/services/agentic-chat-v2/saved-texts/part-cutter.ts
//
// Tasker 178: a long message is kept readable for its chat as a "saved text". Its numbered
// parts let the read tool return one piece at a time. This module cuts them.
//
// Cuts follow structure only, never meaning:
// - the "Attached file: ..." label lines BuildOS writes for every attached file,
// - the "[Page N]" marks BuildOS writes inside an attached PDF,
// - markdown headings, when the outline finds two or more,
// - otherwise blank lines, only as often as needed to keep each part under the size limit.
//
// Neighbouring sections of one file (or of the typed text) are then packed together up to the
// part limit, so 40 short headings make a handful of parts, not 40. Two different attached
// files never share a part.
//
// Parts are in order, never overlap, cover the whole text, and each holds at most
// CHAT_SAVED_TEXT_PART_MAX_CHARS characters. Offsets are JavaScript string offsets into the
// exact string stored in chat_messages.content.
import {
	extractOutline,
	type DocOutlineNode
} from '@buildos/shared-agent-ops/utils/document-outline';
import {
	CHAT_SAVED_TEXT_PART_MAX_CHARS,
	CHAT_SAVED_TEXT_PART_TITLE_MAX_CHARS,
	type ChatSavedTextPartV1
} from '@buildos/shared-types';
import {
	CHAT_ATTACHED_FILE_LABEL_PREFIX,
	parseChatPdfPageMark
} from '$lib/utils/chat-document-text';

/** A head (a file's label line, a short intro) shorter than this joins the part after it. */
const SMALL_HEAD_CHARS = 400;
const CONTINUED_SUFFIX = ' (continued)';

type Line = { start: number; text: string };

type Segment = {
	start: number;
	end: number;
	/** Which region (the typed text, or one attached file) the segment belongs to. */
	region: number;
	fileName: string | null;
	heading: string | null;
	pageFirst: number | null;
	pageLast: number | null;
	/** True for the stretch of a region before its first heading or page mark. */
	isHead: boolean;
};

export function cutSavedTextParts(
	content: string,
	options: { maxPartChars?: number } = {}
): ChatSavedTextPartV1[] {
	const maxChars = Math.max(1, options.maxPartChars ?? CHAT_SAVED_TEXT_PART_MAX_CHARS);
	if (content.length === 0) return [{ n: 1, start: 0, end: 0, title: '' }];

	const lines = splitLines(content);
	const headingTitles = headingStarts(content);
	const segments: Segment[] = [];
	fileRegions(content, lines).forEach((region, index) => {
		segments.push(...regionSegments(region, index, lines, headingTitles));
	});
	const merged = packNeighbours(mergeSmallHeads(segments, content), maxChars);

	const parts: Array<Omit<ChatSavedTextPartV1, 'n'>> = [];
	for (const segment of merged) {
		const title = segmentTitle(segment, content);
		const pieces = splitOversize(content, segment.start, segment.end, maxChars);
		pieces.forEach(([start, end], index) => {
			parts.push({
				start,
				end,
				title:
					index === 0
						? title
						: title
							? continuedTitle(title)
							: firstWords(content.slice(start, end))
			});
		});
	}
	return parts.map((part, index) => ({ n: index + 1, ...part }));
}

function splitLines(content: string): Line[] {
	const lines: Line[] = [];
	let start = 0;
	while (start <= content.length) {
		const newline = content.indexOf('\n', start);
		const end = newline === -1 ? content.length : newline;
		lines.push({ start, text: content.slice(start, end).replace(/\r$/, '') });
		if (newline === -1) break;
		start = newline + 1;
	}
	return lines;
}

/** Heading start offset to heading text, only when the outline finds two or more. */
function headingStarts(content: string): Map<number, string> {
	const flat: DocOutlineNode[] = [];
	const walk = (nodes: DocOutlineNode[]) => {
		for (const node of nodes) {
			flat.push(node);
			if (node.children) walk(node.children);
		}
	};
	walk(extractOutline(content).nodes);
	const starts = new Map<number, string>();
	if (flat.length < 2) return starts;
	for (const node of flat) starts.set(node.char_start, node.text);
	return starts;
}

type Region = { start: number; end: number; fileName: string | null };

/** The text before the first attached file, then one region per attached-file label line. */
function fileRegions(content: string, lines: Line[]): Region[] {
	const labels = lines.filter((line) => line.text.startsWith(CHAT_ATTACHED_FILE_LABEL_PREFIX));
	const regions: Region[] = [];
	if (labels.length === 0 || labels[0]!.start > 0) {
		regions.push({ start: 0, end: labels[0]?.start ?? content.length, fileName: null });
	}
	labels.forEach((label, index) => {
		regions.push({
			start: label.start,
			end: labels[index + 1]?.start ?? content.length,
			fileName: attachedFileName(label.text)
		});
	});
	return regions.filter((region) => region.end > region.start);
}

/** The file name on a label line BuildOS wrote: "Attached file: plan.xlsx (sheet ...)". */
function attachedFileName(labelLine: string): string | null {
	const rest = labelLine.slice(CHAT_ATTACHED_FILE_LABEL_PREFIX.length);
	const details = rest.indexOf(' (');
	const name = (details === -1 ? rest : rest.slice(0, details)).trim();
	return name || null;
}

function regionSegments(
	region: Region,
	regionIndex: number,
	lines: Line[],
	headingTitles: Map<number, string>
): Segment[] {
	const cuts: Array<{ at: number; heading: string | null; page: number | null }> = [];
	for (const line of lines) {
		if (line.start <= region.start || line.start >= region.end) continue;
		const page = parseChatPdfPageMark(line.text);
		if (page !== null) {
			cuts.push({ at: line.start, heading: null, page });
			continue;
		}
		const heading = headingTitles.get(line.start);
		if (heading !== undefined) cuts.push({ at: line.start, heading, page: null });
	}
	// A heading on the region's own first line names the head.
	const leadingHeading = headingTitles.get(region.start) ?? null;
	const segments: Segment[] = [
		{
			start: region.start,
			end: cuts[0]?.at ?? region.end,
			region: regionIndex,
			fileName: region.fileName,
			heading: leadingHeading,
			pageFirst: null,
			pageLast: null,
			isHead: cuts.length > 0
		}
	];
	cuts.forEach((cut, index) => {
		segments.push({
			start: cut.at,
			end: cuts[index + 1]?.at ?? region.end,
			region: regionIndex,
			fileName: region.fileName,
			heading: cut.heading,
			pageFirst: cut.page,
			pageLast: cut.page,
			isHead: false
		});
	});
	return segments;
}

/**
 * A short head (a file's label and fence line, a one-line intro, blank space) is folded
 * into the part after it, so no part is only a label. A blank stretch at the very end
 * joins the part before it.
 */
function mergeSmallHeads(segments: Segment[], content: string): Segment[] {
	const out: Segment[] = [];
	let carryStart: number | null = null;
	segments.forEach((segment, index) => {
		const next = segments[index + 1];
		const text = content.slice(segment.start, segment.end);
		const blank = text.trim().length === 0;
		const smallHead =
			(segment.isHead || segment.fileName === null) &&
			segment.heading === null &&
			text.length < SMALL_HEAD_CHARS;
		const startsNewFile = next !== undefined && next.region !== segment.region;
		if (next && (blank || (smallHead && (segment.isHead || startsNewFile)))) {
			carryStart ??= segment.start;
			return;
		}
		const start = carryStart ?? segment.start;
		carryStart = null;
		if (blank && out.length > 0) {
			out[out.length - 1] = { ...out[out.length - 1]!, end: segment.end };
			return;
		}
		out.push({ ...segment, start });
	});
	return out;
}

/**
 * Neighbouring segments of one region share a part while they fit: consecutive pages of a
 * PDF, and consecutive sections of a text. Pages pack only with pages. A packed part keeps the
 * title of its first section (a file's head keeps the file name). Segments of two different
 * regions, so two different attached files, are never packed together.
 */
function packNeighbours(segments: Segment[], maxChars: number): Segment[] {
	const out: Segment[] = [];
	for (const segment of segments) {
		const previous = out.at(-1);
		const fits =
			previous !== undefined &&
			previous.region === segment.region &&
			segment.end - previous.start <= maxChars;
		if (fits && previous.pageLast !== null && segment.pageFirst !== null) {
			out[out.length - 1] = { ...previous, end: segment.end, pageLast: segment.pageLast };
			continue;
		}
		if (fits && previous.pageFirst === null && segment.pageFirst === null) {
			out[out.length - 1] = {
				...previous,
				end: segment.end,
				heading: previous.heading ?? (previous.fileName ? null : segment.heading)
			};
			continue;
		}
		out.push(segment);
	}
	return out;
}

function segmentTitle(segment: Segment, content: string): string {
	if (segment.pageFirst !== null) {
		const pages =
			segment.pageLast !== null && segment.pageLast !== segment.pageFirst
				? `pages ${segment.pageFirst} to ${segment.pageLast}`
				: `page ${segment.pageFirst}`;
		return clipTitle(segment.fileName ? `${segment.fileName}, ${pages}` : capitalize(pages));
	}
	if (segment.heading) return clipTitle(segment.heading);
	if (segment.fileName) return clipTitle(segment.fileName);
	return firstWords(content.slice(segment.start, segment.end));
}

/**
 * Cuts [start, end) into pieces of at most maxChars: at blank lines when it can, then at a
 * line break, then at a space, and only as a last resort mid-word (never inside a surrogate
 * pair).
 */
function splitOversize(
	content: string,
	start: number,
	end: number,
	maxChars: number
): Array<[number, number]> {
	const pieces: Array<[number, number]> = [];
	let cursor = start;
	while (end - cursor > maxChars) {
		const limit = cursor + maxChars;
		const cut =
			lastParagraphStart(content, cursor, limit) ??
			lastBreakAfter(content, cursor, limit, '\n') ??
			lastBreakAfter(content, cursor, limit, ' ') ??
			safeHardCut(content, cursor, limit);
		pieces.push([cursor, cut]);
		cursor = cut;
	}
	pieces.push([cursor, end]);
	return pieces;
}

/** The last start of a paragraph (a line after a blank line) in (from, limit]. */
function lastParagraphStart(content: string, from: number, limit: number): number | null {
	let found: number | null = null;
	let lineStart = content.lastIndexOf('\n', from) + 1;
	let previousBlank = false;
	while (lineStart <= limit && lineStart < content.length) {
		const newline = content.indexOf('\n', lineStart);
		const lineEnd = newline === -1 ? content.length : newline;
		const blank = content.slice(lineStart, lineEnd).trim().length === 0;
		if (previousBlank && !blank && lineStart > from) found = lineStart;
		previousBlank = blank;
		if (newline === -1) break;
		lineStart = newline + 1;
	}
	return found;
}

function lastBreakAfter(
	content: string,
	from: number,
	limit: number,
	separator: string
): number | null {
	const index = content.lastIndexOf(separator, limit - 1);
	return index >= from && index + 1 > from ? index + 1 : null;
}

function safeHardCut(content: string, from: number, limit: number): number {
	const code = content.charCodeAt(limit - 1);
	const highSurrogate = code >= 0xd800 && code <= 0xdbff;
	return highSurrogate && limit - 1 > from ? limit - 1 : limit;
}

/** The first words of a part, on one line, at most the title limit. */
export function firstWords(text: string): string {
	const flat = text
		.replace(/\s+/g, ' ')
		.replace(/^[\s#>*\-`~]+/, '')
		.trim();
	return clipTitle(flat);
}

function clipTitle(value: string, max = CHAT_SAVED_TEXT_PART_TITLE_MAX_CHARS): string {
	const flat = value.replace(/\s+/g, ' ').trim();
	if (flat.length <= max) return flat;
	const room = flat.slice(0, max - 3);
	const space = room.lastIndexOf(' ');
	return `${(space > max / 2 ? room.slice(0, space) : room).trimEnd()}...`;
}

function continuedTitle(title: string): string {
	return `${clipTitle(title, CHAT_SAVED_TEXT_PART_TITLE_MAX_CHARS - CONTINUED_SUFFIX.length)}${CONTINUED_SUFFIX}`;
}

function capitalize(value: string): string {
	return value.charAt(0).toUpperCase() + value.slice(1);
}
