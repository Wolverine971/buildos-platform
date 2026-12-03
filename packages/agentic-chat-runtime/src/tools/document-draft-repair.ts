// packages/agentic-chat-runtime/src/tools/document-draft-repair.ts
//
// Repairs a draft that only takes lines out, without another model call: start again from
// the document as it was, and take out ONLY the lines the check backed up. Every line the
// check doubted stays exactly where it was.
//
// A model asked to "do it again, but keep these lines" rewrites the whole document and makes
// new mistakes (measured 2026-12-03 on real questionnaires: one redraft removed 28 lines,
// others came back unchanged or unreadable). Code cannot invent a line, so the rebuilt
// document is the original with lines missing and nothing else.
//
// The rules, all on Markdown structure, never on what a line means:
//   - It only runs when the draft is a pure deletion: every line of the draft is a line of
//     the original, in the original order. A draft that moves, edits or adds a line is not
//     repaired here at all.
//   - A line that says something goes only when the check backed its removal up.
//   - A layout line (the check's "structure": an empty answer placeholder, a divider) goes
//     or stays with the line above it.
//   - A heading goes only when the check let it go AND nothing is left under it.
//   - Nothing inside a fenced code block is ever taken out here.
//   - A numbered list is renumbered only where one of its own items went.
import {
	bareLine,
	lineDelta,
	quotesShareAPassage,
	type DocumentDraftCheckV1,
	type DraftCheckLineV1
} from './document-draft-checker';

export type DocumentDraftRepairV1 = {
	/** The original with only the backed-up removals taken out. */
	content: string;
	/** Distinct lines the draft took out that stay, with the check's verdict on each. */
	restored: DraftCheckLineV1[];
	/** Distinct lines taken out that say something (not headings, placeholders or dividers). */
	removed: DraftCheckLineV1[];
};

/** A numbered list item: up to three digits, so a year at the start of a line is not one. */
const LIST_ITEM = /^(\s*)(\d{1,3})([.)])(\s+)/;
const HEADING = /^\s{0,3}(#{1,6})\s/;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;

/** For every line: is it inside a fenced code block (the fence lines included)? */
function fencedLines(source: string[]): boolean[] {
	const inside: boolean[] = [];
	let open: string | null = null;
	for (const line of source) {
		const fence = FENCE.exec(line)?.[1] ?? null;
		if (open === null) {
			if (fence) open = fence[0]!;
			inside.push(fence !== null);
		} else {
			inside.push(true);
			if (fence && fence[0] === open) open = null;
		}
	}
	return inside;
}

/**
 * Renumbers the lists that lost an item. Each indentation has its own count, an item that
 * carried on from the one before it (n, then n + 1) still carries on, and a list that started
 * over still starts over. A kept item's number changes only when an item before it in the
 * same list went.
 */
function renumber(source: string[], drop: Set<number>, fenced: boolean[]): Map<number, string> {
	const changed = new Map<number, string>();
	// Per indentation: the number the last item had in the original, the number the last
	// kept item has in the result (null while none is kept), and where the list started.
	const state = new Map<string, { original: number; result: number | null; start: number }>();
	source.forEach((line, index) => {
		if (fenced[index]) return;
		const match = LIST_ITEM.exec(line);
		if (!match) return;
		const indent = match[1]!;
		const n = Number(match[2]);
		// A shallower item ends the lists nested under the one before it.
		for (const key of [...state.keys()]) if (key.length > indent.length) state.delete(key);
		const previous = state.get(indent);
		const carriesOn = previous !== undefined && n === previous.original + 1;
		const start = carriesOn ? previous!.start : n;
		if (drop.has(index)) {
			state.set(indent, { original: n, result: carriesOn ? previous!.result : null, start });
			return;
		}
		const result = !carriesOn ? n : previous!.result === null ? start : previous!.result + 1;
		state.set(indent, { original: n, result, start });
		if (result !== n) changed.set(index, line.replace(LIST_ITEM, `$1${result}$3$4`));
	});
	return changed;
}

/**
 * The original minus the removals the check backed up. Null when this cannot be done safely
 * in code: the draft is not a pure deletion, the check is not about this draft, or a line
 * inside a code block was taken out.
 */
export function repairDraftByRestoring(
	before: string,
	after: string,
	check: DocumentDraftCheckV1
): DocumentDraftRepairV1 | null {
	if (check.added.length > 0) return null;
	const delta = lineDelta(before, after);
	if (!delta.pureDeletion) return null;
	const source = before.split('\n');
	const taken = new Set(delta.removedAt);
	const fenced = fencedLines(source);
	for (const index of taken) if (fenced[index]) return null;

	// One verdict per distinct line. A line the check never saw cannot be repaired around.
	const byText = new Map<string, DraftCheckLineV1>();
	for (const line of check.removed) if (!byText.has(line.text)) byText.set(line.text, line);
	const verdict = (index: number) => byText.get(bareLine(source[index]!));
	for (const index of taken) if (!verdict(index)) return null;

	const isBlank = (index: number) => source[index]!.trim() === '';
	const isHeading = (index: number) => !fenced[index] && HEADING.test(source[index]!);
	/** A taken line the check called layout: it has no fate of its own. */
	const isLayout = (index: number) =>
		taken.has(index) && !isHeading(index) && verdict(index)?.verdict === 'structure';

	const drop = new Set<number>();
	const restored = new Map<string, DraftCheckLineV1>();
	const removed = new Map<string, DraftCheckLineV1>();
	// 1. Lines that say something: out only when the check backed the removal up.
	for (const index of taken) {
		if (isHeading(index) || isLayout(index)) continue;
		const line = verdict(index)!;
		if (line.ok) {
			drop.add(index);
			removed.set(line.text, line);
		} else {
			restored.set(line.text, line);
		}
	}
	// 2. A layout line goes or stays with the line above it. Under a heading, or at the very
	//    top, it waits for the heading's fate.
	const above = (index: number): number | null => {
		for (let k = index - 1; k >= 0; k--) {
			if (isBlank(k) || isLayout(k)) continue;
			return k;
		}
		return null;
	};
	const waiting: number[] = [];
	for (const index of taken) {
		if (!isLayout(index)) continue;
		const owner = above(index);
		if (owner !== null && !isHeading(owner)) {
			if (drop.has(owner)) drop.add(index);
		} else {
			waiting.push(index);
		}
	}
	// 3. A heading goes only when the check let it go and nothing is left under it. Deeper
	//    headings first, so an emptied sub-section can empty its parent.
	const level = (index: number) => HEADING.exec(source[index]!)![1]!.length;
	const sectionEnd = (index: number) => {
		for (let k = index + 1; k < source.length; k++)
			if (isHeading(k) && level(k) <= level(index)) return k;
		return source.length;
	};
	const headings = [...taken].filter(isHeading).sort((x, y) => level(y) - level(x) || x - y);
	for (const index of headings) {
		const line = verdict(index)!;
		let left = false;
		for (let k = index + 1; k < sectionEnd(index) && !left; k++) {
			if (isBlank(k) || isLayout(k)) continue;
			left = !drop.has(k);
		}
		if (line.ok && !left) {
			drop.add(index);
			// A heading that says something (a question written as a heading) is a real removal.
			if (line.verdict !== 'structure') removed.set(line.text, line);
		} else if (!line.ok) {
			restored.set(line.text, line);
		}
	}
	// 4. Layout directly under a heading goes with that heading; at the very top it stays.
	for (const index of waiting) {
		const owner = above(index);
		if (owner !== null && drop.has(owner)) drop.add(index);
	}

	// Rebuild: the original's lines, untouched, minus the dropped ones. Where a line went,
	// the blank line it leaves doubled is closed up; no other spacing changes.
	const numbers = renumber(source, drop, fenced);
	const out: string[] = [];
	let droppedSinceKept = false;
	source.forEach((line, index) => {
		if (drop.has(index)) {
			droppedSinceKept = true;
			return;
		}
		const blank = line.trim() === '';
		if (blank && droppedSinceKept && (out.length === 0 || out[out.length - 1]!.trim() === ''))
			return;
		out.push(numbers.get(index) ?? line);
		if (!blank) droppedSinceKept = false;
	});
	if (droppedSinceKept) {
		while (out.length > 0 && out[out.length - 1]!.trim() === '') out.pop();
		// The document still ends the way it did: with a line break, or without one.
		if (out.length > 0 && source[source.length - 1] === '') out.push('');
	}
	return {
		content: out.join('\n'),
		restored: [...restored.values()],
		removed: [...removed.values()]
	};
}

/**
 * Two independent checks of the same draft, read as one: a line counts as backed up only
 * when both checks backed it up. Null when the checks did not look at the same lines.
 */
export function combineDocumentDraftChecks(
	first: DocumentDraftCheckV1,
	second: DocumentDraftCheckV1
): DocumentDraftCheckV1 | null {
	const same = (a: DraftCheckLineV1[], b: DraftCheckLineV1[]) =>
		a.length === b.length && a.every((line, index) => line.text === b[index]!.text);
	if (!same(first.removed, second.removed) || !same(first.added, second.added)) return null;
	const merge = (a: DraftCheckLineV1[], b: DraftCheckLineV1[]) =>
		a.map((line, index) => {
			const other = b[index]!;
			// Show the doubting check's verdict and reason.
			if (!line.ok || !other.ok) return { ...(line.ok ? other : line), ok: false };
			// A line is layout only when both checks call it layout. If one of them read it as
			// saying something, it is treated as a line that says something.
			if (line.verdict === 'structure') return other;
			if (other.verdict === 'structure') return line;
			// Both back the removal up. When they do it with passages, they must have found the
			// same passage: a real sentence that has nothing to do with the line also "is in the
			// source", and two checkers rarely pick the same wrong one.
			const mine = line.quotes.filter((quote) => quote.found);
			const theirs = other.quotes.filter((quote) => quote.found);
			if (mine.length === 0 && theirs.length === 0) return line;
			const agreed = mine.find((quote) =>
				theirs.some((candidate) => quotesShareAPassage(quote, candidate))
			);
			// Each has proof, but not the same proof: the line stays, and the rest of the document
			// is still checked. ('unchecked' would mean the check never covered this line.)
			if (!agreed) return { ...line, verdict: 'unconfirmed' as const, ok: false };
			// The agreed passage first: it is the one shown as proof.
			return {
				...line,
				quotes: [agreed, ...line.quotes.filter((quote) => quote !== agreed)]
			};
		});
	const reasons = [...new Set([...first.reasons, ...second.reasons])];
	return {
		verdict: first.verdict === 'clear' && second.verdict === 'clear' ? 'clear' : 'look',
		reasons,
		removed: merge(first.removed, second.removed),
		added: merge(first.added, second.added)
	};
}
