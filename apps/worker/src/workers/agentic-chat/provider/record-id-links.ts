// apps/worker/src/workers/agentic-chat/provider/record-id-links.ts
//
// A reply sometimes prints the raw ID of a project, task or document: in backticks,
// in parentheses after the name, or as the target of a Markdown link (which opens
// nothing). This step turns each such ID into a link that shows the record's name.
//
// It is plain code on the finished text: no model call and no database read. A
// record is only named and linked from what this turn already holds (admitted
// context, finder picks, completed first-party tool results, the write ledger).
// An ID the turn cannot identify stays exactly as written. A goal, plan, milestone
// or risk the turn can name has no page of its own, so its ID gives way to its
// name as plain text.
//
// Everything matched here is a structured format: UUIDs, record routes, Markdown
// link syntax, and the fixed label that sits beside an ID ("ID", or the record's own
// kind from tool evidence). Prose is never read for meaning (AGENTS.md).
import {
	buildWriteLedger,
	doesToolExecutionRequireUserAction
} from '@buildos/agentic-chat-runtime/loop';
import { Lexer, type Token } from 'marked';
import {
	type RecordLinkSources,
	collectTurnRecordEvidence,
	recordRoute,
	uuid
} from './record-links';

/** Goals, plans, milestones and risks open inside their project page, not on a page of their own. */
const NAMED_ONLY = new Set(['goal', 'plan', 'milestone', 'risk']);
type Kind = 'project' | 'task' | 'document' | 'goal' | 'plan' | 'milestone' | 'risk';
/**
 * `url` is null when there is nothing to open: the turn deleted or archived the
 * record, or its kind has no page of its own. Such a record is named, never linked.
 */
type KnownRecord = { kind: Kind; title: string; url: string | null };
/** null: the turn saw this ID under two homes or two kinds, so it names nothing. */
type Catalog = Map<string, KnownRecord | null>;

type LinkSpan = {
	start: number;
	end: number;
	label: string;
	href: string;
	hrefStart: number;
	hrefEnd: number;
};
type Spot =
	/** A bare ID in running text. */
	| { type: 'text'; id: string; start: number; end: number }
	/** A code span that holds one ID and nothing else; the range includes its backticks. */
	| { type: 'code'; id: string; start: number; end: number }
	/** `[label](<id>)`: a link whose target is a bare ID. */
	| { type: 'href'; id: string; start: number; link: LinkSpan }
	/** `[<id>](/projects/...)`: a record link whose label is a bare ID. */
	| { type: 'label'; id: string; start: number; link: LinkSpan };
type Edit = { start: number; end: number; text: string };
/** `writes`: record links the edits add. `drops`: link targets the edits take away. */
type Plan = { edits: Edit[]; writes: string[]; drops: string[] };

const anyId = new RegExp(uuid, 'gi');
const bareId = new RegExp(`^${uuid}$`, 'i');
const idTag = new RegExp(`(${uuid})x(\\d+)x`, 'gi');
/** An ID wrapped only in emphasis or backticks, as a link label. */
const idLabel = new RegExp(`^[\\s*_\`]*(${uuid})[\\s*_\`]*$`, 'i');
// A character that makes the ID part of something longer: a path, a query string,
// a `kind:id` reference, a file name. Those are left alone.
const joinsBefore = /[\w/\\=@&?#%+.~:$-]/;
const joinsAfter = /[\w/\\=@&%+~$-]/;
// The label a reply puts beside an ID: "ID", "ID:", "id #", the record's kind,
// or the field name a tool result used ("task_id").
const idWord = /(?:^|[^\w])((?:id|uuid)[ \t]*[:#]?[ \t]*)$/i;
const kinds = 'project|task|document|doc|goal|plan|milestone|risk';
const kindWord = new RegExp(`(?:^|[^\\w])((${kinds})[ \\t]+)$`, 'i');
const fieldWord = new RegExp(`(?:^|[^\\w])((${kinds})_id[ \\t]*[:#=]?[ \\t]*)$`, 'i');
// An em dash, en dash or spaced hyphen between a name and its ID.
const dashLead = /[ \t]+[\u2014\u2013-][ \t]+$/;
/** How far before "(ID x)" a name may stand and still be the thing the ID labels. */
const NAME_TO_ID_GAP = 32;
/** What may sit between a name and an ID that follows it directly: closing emphasis or quotes. */
const closers = /^[*_"'\u201d\u2019]*$/;

function untag(text: string): string {
	return text.replace(idTag, '$1');
}

/**
 * A record title as link text. Titles are plain text: brackets are common in them,
 * and a pipe would split a table row.
 */
function titleText(title: string): string {
	return title
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 240)
		.replace(/[\\`*_<>[\]|]/g, '\\$&');
}

function comparable(text: string): string {
	return text
		.replace(/[\\`*_]/g, '')
		.replace(/\s+/g, ' ')
		.trim()
		.toLowerCase();
}

/** The canonical path of a record link, or null for anything else. */
function routeOf(href: string): string | null {
	const match = recordRoute.exec(href.trim());
	if (!match) return null;
	const [, , project, collection, child] = match;
	return `/projects/${project}${child ? `/${collection}/${child}` : ''}`.toLowerCase();
}

function knownRecords(sources: RecordLinkSources): Catalog {
	const known: Catalog = new Map();
	for (const ref of collectTurnRecordEvidence(sources)) {
		const id = ref.id.toLowerCase();
		const url = ref.url.toLowerCase();
		const seen = known.get(id);
		if (seen === null) continue;
		if (seen && seen.url !== url) {
			known.set(id, null);
			continue;
		}
		// The latest sighting carries the freshest name.
		known.set(id, { kind: ref.kind, url, title: ref.title.trim() || seen?.title || '' });
	}
	const open = sources.contextPayload?.projectId;
	if (typeof open === 'string' && bareId.test(open) && !known.has(open.toLowerCase())) {
		const id = open.toLowerCase();
		known.set(id, { kind: 'project', url: `/projects/${id}`, title: '' });
	}
	const nameOnly = (kind: string | undefined, id: string, title: string | undefined) => {
		const key = id.toLowerCase();
		if (!kind || !NAMED_ONLY.has(kind) || !title?.trim() || !bareId.test(id)) return;
		if (!known.has(key)) known.set(key, { kind: kind as Kind, title: title.trim(), url: null });
	};
	for (const index of sources.recordIndexes ?? []) {
		if (index.kind !== 'finder_record_index') continue;
		for (const record of index.records) nameOnly(record.kind, record.id, record.title);
	}
	// The ledger names what a save called its record (a new project's result carries
	// no name) and tells which records this turn removed. It never supplies a route.
	const settled = sources.executions.filter(
		(execution) => !doesToolExecutionRequireUserAction(execution)
	);
	for (const entry of buildWriteLedger(settled)) {
		if (entry.status !== 'success' || !entry.entityId) continue;
		nameOnly(entry.entityKind, entry.entityId, entry.title);
		const record = known.get(entry.entityId.toLowerCase());
		if (!record || record.kind !== entry.entityKind) continue;
		if (entry.title?.trim()) record.title = entry.title.trim();
		if (
			entry.action === 'delete' ||
			entry.action === 'archive' ||
			entry.stateKey === 'archived'
		) {
			record.url = null;
		}
	}
	return known;
}

/**
 * Find every ID the reply shows and what kind of Markdown it sits in. Marked gives
 * raw text but no offsets, so each ID is tagged with its own offset in a parsing
 * copy. An ID inside a code block, a longer code span, an image, HTML, a pasted URL
 * or an ordinary link is never reported, so it is never edited.
 */
function findSpots(answer: string): { spots: Spot[]; links: LinkSpan[]; hrefs: string[] } {
	const offsets = new Set<number>();
	const tagged = answer.replace(anyId, (id, offset: number) => {
		offsets.add(offset);
		return `${id}x${offset}x`;
	});
	const spots: Spot[] = [];
	const links: LinkSpan[] = [];
	const hrefs: string[] = [];
	const marks = (raw: string) =>
		[...raw.matchAll(idTag)]
			.map((match) => ({ id: match[1]!, start: Number(match[2]), index: match.index }))
			.filter((mark) => offsets.has(mark.start) && answer.startsWith(mark.id, mark.start));

	const locate = (token: Token & { href: string }): LinkSpan | null => {
		const [first] = marks(token.raw);
		if (!first) return null;
		const raw = untag(token.raw);
		const start = first.start - first.index;
		if (!answer.startsWith(raw, start)) return null;
		const boundary = raw.lastIndexOf('](');
		if (boundary < 0) return null;
		const href = untag(token.href);
		const at = raw.indexOf(href, boundary + 2);
		if (!href || at < 0) return null;
		return {
			start,
			end: start + raw.length,
			label: raw.slice(1, boundary),
			href,
			hrefStart: start + at,
			hrefEnd: start + at + href.length
		};
	};

	const visit = (tokens: readonly Token[]): void => {
		for (const token of tokens) {
			if (token.type === 'code' || token.type === 'html' || token.type === 'image') continue;
			if (token.type === 'codespan') {
				const [only, ...rest] = marks(token.raw);
				if (!only || rest.length || untag(token.text).trim().length !== only.id.length)
					continue;
				let start = only.start;
				let end = only.start + only.id.length;
				while (answer[start - 1] === ' ') start -= 1;
				while (answer[end] === ' ') end += 1;
				while (answer[start - 1] === '`' && answer[end] === '`') {
					start -= 1;
					end += 1;
				}
				// The backticks must be the code span's own.
				if (answer[start] !== '`' || answer[end - 1] !== '`') continue;
				spots.push({ type: 'code', id: only.id, start, end });
				continue;
			}
			if (token.type === 'link') {
				hrefs.push(untag(token.href).toLowerCase());
				// A pasted URL is not a Markdown link.
				if (!token.raw.startsWith('[')) continue;
				const link = locate(token as Token & { href: string });
				if (!link) continue;
				links.push(link);
				const labelled = idLabel.exec(link.label);
				if (bareId.test(link.href)) {
					spots.push({ type: 'href', id: link.href, start: link.start, link });
				} else if (labelled && routeOf(link.href)) {
					spots.push({ type: 'label', id: labelled[1]!, start: link.start, link });
				}
				continue;
			}
			if (token.type === 'table') {
				for (const cell of token.header) visit(cell.tokens);
				for (const row of token.rows) for (const cell of row) visit(cell.tokens);
				continue;
			}
			if (token.type === 'list') {
				for (const item of token.items) visit(item.tokens);
				continue;
			}
			if ('tokens' in token && token.tokens?.length) {
				visit(token.tokens);
				continue;
			}
			if (token.type !== 'text') continue;
			for (const mark of marks(token.raw)) {
				const end = mark.start + mark.id.length;
				const before = answer[mark.start - 1] ?? '';
				const after = answer[end] ?? '';
				if (joinsBefore.test(before) || joinsAfter.test(after)) continue;
				// "x.json" and "x:8080" are one token; "x." and "x: done" end a phrase.
				if ((after === '.' || after === ':') && /\w/.test(answer[end + 1] ?? '')) continue;
				spots.push({ type: 'text', id: mark.id, start: mark.start, end });
			}
		}
	};
	visit(Lexer.lex(tagged));
	spots.sort((a, b) => a.start - b.start);
	return { spots, links, hrefs };
}

function linkHrefs(markdown: string): string[] {
	const hrefs: string[] = [];
	const visit = (tokens: readonly Token[]): void => {
		for (const token of tokens) {
			if (token.type === 'link') hrefs.push(token.href.toLowerCase());
			else if (token.type === 'table') {
				for (const cell of token.header) visit(cell.tokens);
				for (const row of token.rows) for (const cell of row) visit(cell.tokens);
			} else if (token.type === 'list') {
				for (const item of token.items) visit(item.tokens);
			} else if ('tokens' in token && token.tokens?.length) visit(token.tokens);
		}
	};
	visit(Lexer.lex(markdown));
	return hrefs;
}

function count(values: readonly string[], value: string): number {
	return values.filter((item) => item === value).length;
}

function rewrite(answer: string, sources: RecordLinkSources): string {
	const { spots, links, hrefs } = findSpots(answer);
	if (!spots.length) return answer;
	const known = knownRecords(sources);
	const shown = (record: KnownRecord) =>
		record.title ? titleText(record.title) : `Open ${record.kind}`;
	const linkTo = (record: KnownRecord) =>
		record.url ? `[${shown(record)}](${record.url})` : titleText(record.title);

	const accepted: Edit[] = [];
	const written: string[] = [];
	const dropped: string[] = [];
	/** Title text already turned into a link this pass, by where it starts. */
	const wrapped = new Map<number, string>();
	const accept = (plan: Plan | null): boolean => {
		if (!plan?.edits.length) return false;
		const clash = plan.edits.some((edit) =>
			accepted.some((taken) => edit.start < taken.end && taken.start < edit.end)
		);
		if (clash) return false;
		accepted.push(...plan.edits);
		written.push(...plan.writes);
		dropped.push(...plan.drops);
		return true;
	};

	const planLinkTarget = (spot: Extract<Spot, { type: 'href' }>): Plan | null => {
		const { link } = spot;
		const record = known.get(spot.id.toLowerCase());
		const labelIsId = idLabel.test(link.label);
		const drops = [link.href.toLowerCase()];
		const whole = (text: string): Plan | null =>
			text
				? { edits: [{ start: link.start, end: link.end, text }], writes: [], drops }
				: null;
		// A bare ID opens nothing in any app. With no proven record, keep the words.
		if (!record) return whole(link.label);
		if (!record.url) {
			return whole(labelIsId ? titleText(record.title) || link.label : link.label);
		}
		const edits: Edit[] = [{ start: link.hrefStart, end: link.hrefEnd, text: record.url }];
		if (labelIsId) {
			edits.push({
				start: link.start + 1,
				end: link.start + 1 + link.label.length,
				text: shown(record)
			});
		}
		return { edits, writes: [record.url], drops };
	};

	const planLinkLabel = (spot: Extract<Spot, { type: 'label' }>): Plan | null => {
		const { link } = spot;
		const record = known.get(spot.id.toLowerCase());
		if (!record) return null;
		const label = { start: link.start + 1, end: link.start + 1 + link.label.length };
		if (!record.url) {
			const title = titleText(record.title);
			if (!title) return null;
			// A goal or milestone keeps the page the reply pointed at and gains its name.
			// A record this turn removed has no page left, so only the name stays.
			return NAMED_ONLY.has(record.kind)
				? { edits: [{ ...label, text: title }], writes: [], drops: [] }
				: {
						edits: [{ start: link.start, end: link.end, text: title }],
						writes: [],
						drops: [link.href.toLowerCase()]
					};
		}
		const edits: Edit[] = [{ ...label, text: shown(record) }];
		if (routeOf(link.href) === record.url) return { edits, writes: [], drops: [] };
		edits.push({ start: link.hrefStart, end: link.hrefEnd, text: record.url });
		return { edits, writes: [record.url], drops: [link.href.toLowerCase()] };
	};

	const planLooseId = (spot: Extract<Spot, { type: 'text' | 'code' }>): Plan[] => {
		const record = known.get(spot.id.toLowerCase());
		if (!record || (!record.url && !record.title)) return [];
		const lineStart = answer.lastIndexOf('\n', spot.start - 1) + 1;
		const fits = (named: string) =>
			named.toLowerCase() === record.kind ||
			(named.toLowerCase() === 'doc' && record.kind === 'document');
		// The label beside the ID: "ID `x`", "task x", "project ID: x", "task_id: x".
		// `idStart` is where "ID" begins; `labelStart` also takes in the kind word.
		const head = answer.slice(lineStart, spot.start);
		const field = fieldWord.exec(head);
		let idStart = spot.start;
		let labelStart = spot.start;
		if (field && fits(field[2]!)) {
			idStart = labelStart = spot.start - field[1]!.length;
		} else {
			const idMatch = idWord.exec(head);
			if (idMatch) idStart = spot.start - idMatch[1]!.length;
			const kindMatch = kindWord.exec(answer.slice(lineStart, idStart));
			labelStart =
				kindMatch && fits(kindMatch[2]!) ? idStart - kindMatch[1]!.length : idStart;
		}

		const plans: Plan[] = [];
		// Where the name already stands beside the ID, the ID is the redundant part and
		// is cut. `anchor` is where the name (or its link) has to end. A `tight` cut
		// needs the name right there; a parenthesis may sit a few words after it.
		let found: { start: number; end: number; anchor: number; tight: boolean } | null = null;
		let open = labelStart;
		while (answer[open - 1] === ' ') open -= 1;
		let close = spot.end;
		while (answer[close] === ' ') close += 1;
		const lead = answer.slice(lineStart, labelStart);
		const comma = /,[ \t]*$/.exec(lead);
		const trailing = /^,[ \t]*/.exec(answer.slice(spot.end));
		if (answer[open - 1] === '(' && (answer[close] === ')' || trailing)) {
			let anchor = open - 1;
			while (answer[anchor - 1] === ' ' || answer[anchor - 1] === '\t') anchor -= 1;
			found =
				answer[close] === ')'
					? // "Name (task x)": the whole parenthesis goes.
						{ start: anchor, end: close + 1, anchor, tight: false }
					: // "Name (task_id x, state: todo)": the rest of the parenthesis stays.
						{ start: open, end: spot.end + trailing![0].length, anchor, tight: false };
		} else if (comma && answer[close] === ')') {
			// "(read in full, Name, id x)".
			const at = labelStart - comma[0].length;
			found = { start: at, end: spot.end, anchor: at, tight: true };
		} else if (dashLead.test(lead)) {
			const at = labelStart - dashLead.exec(lead)![0].length;
			found = { start: at, end: spot.end, anchor: at, tight: true };
		} else if (open < labelStart) {
			found = { start: open, end: spot.end, anchor: open, tight: true };
		}
		const cut = found;
		if (cut && cut.anchor > lineStart) {
			const removal: Edit = { start: cut.start, end: cut.end, text: '' };
			const link = links.find((candidate) => candidate.end === cut.anchor);
			if (link) {
				const target = bareId.test(link.href)
					? (known.get(link.href.toLowerCase())?.url ?? null)
					: routeOf(link.href);
				const project = record.url?.split('/').slice(0, 3).join('/');
				if (record.url && target === record.url) {
					plans.push({ edits: [removal], writes: [], drops: [] });
				} else if (
					record.url &&
					record.kind !== 'project' &&
					record.title &&
					target === project &&
					!bareId.test(link.href) &&
					comparable(link.label) === comparable(record.title)
				) {
					// The name was linked to its project page; point it at the record.
					plans.push({
						edits: [
							{ start: link.hrefStart, end: link.hrefEnd, text: record.url },
							removal
						],
						writes: [record.url],
						drops: [link.href.toLowerCase()]
					});
				} else if (
					!record.url &&
					record.title &&
					comparable(link.label) === comparable(record.title)
				) {
					// Removed this turn: the name stays as text and its ID goes.
					plans.push({ edits: [removal], writes: [], drops: [] });
				}
			} else if (record.title) {
				const before = answer.slice(lineStart, cut.anchor);
				const at = before.lastIndexOf(record.title);
				const titleEnd = at + record.title.length;
				const start = lineStart + at;
				const between = before.slice(titleEnd);
				const plain =
					at >= 0 &&
					(cut.tight ? closers.test(between) : between.length <= NAME_TO_ID_GAP) &&
					!/\w/.test(before[at - 1] ?? '') &&
					!/\w/.test(before[titleEnd] ?? '') &&
					!/[`<>|\n]/.test(record.title) &&
					!before.includes('<') &&
					!before.slice(at).includes('](') &&
					!between.includes('|') &&
					count([...before.slice(0, at)], '`') % 2 === 0;
				if (plain && (!record.url || wrapped.get(start) === record.url)) {
					plans.push({ edits: [removal], writes: [], drops: [] });
				} else if (plain && record.url && !wrapped.has(start)) {
					const url = record.url;
					plans.push({
						edits: [
							{
								start,
								end: start + record.title.length,
								text: `[${record.title.replace(/[[\]]/g, '\\$&')}](${url})`
							},
							removal
						],
						writes: [url],
						drops: []
					});
				}
			}
		}
		// Otherwise the ID itself becomes the named link. "ID" goes; the kind word stays.
		plans.push({
			edits: [{ start: idStart, end: spot.end, text: linkTo(record) }],
			writes: record.url ? [record.url] : [],
			drops: []
		});
		return plans;
	};

	for (const spot of spots) {
		if (spot.type === 'href') accept(planLinkTarget(spot));
		else if (spot.type === 'label') accept(planLinkLabel(spot));
		else {
			for (const plan of planLooseId(spot)) {
				if (!accept(plan)) continue;
				const wrap = plan.edits.find((edit) => edit.text.startsWith('['));
				if (wrap && plan.edits.length > 1 && plan.writes[0])
					wrapped.set(wrap.start, plan.writes[0]);
				break;
			}
		}
	}
	if (!accepted.length) return answer;

	accepted.sort((a, b) => a.start - b.start);
	let output = '';
	let copied = 0;
	for (const edit of accepted) {
		output += answer.slice(copied, edit.start) + edit.text;
		copied = edit.end;
	}
	output += answer.slice(copied);
	if (!output.trim()) return answer;
	// Every link written must read back as a real link to that record. If Markdown
	// around an edit swallowed one, the reply goes out as the model wrote it.
	const after = linkHrefs(output);
	for (const url of new Set(written)) {
		const expected = count(hrefs, url) + count(written, url) - count(dropped, url);
		if (count(after, url) < expected) return answer;
	}
	return output;
}

/**
 * Turn raw project, task and document IDs in a finished reply into links that show
 * the record's name. Unknown IDs, and IDs inside code blocks or real URLs, are kept.
 * A defect here must never cost the user their reply, so any failure returns the
 * text unchanged.
 */
export function linkRawRecordIds(answer: string, sources: RecordLinkSources): string {
	if (!answer || answer.search(anyId) < 0) return answer;
	try {
		return rewrite(answer, sources);
	} catch {
		return answer;
	}
}
