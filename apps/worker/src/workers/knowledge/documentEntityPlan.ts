// apps/worker/src/workers/knowledge/documentEntityPlan.ts
//
// Noise control and the knowledge write for people and organizations the local NER model found
// in one document (tasker 165). Pure: no model, no database.
//
// Kept: a person or organization the model is confident about (mean probability ≥ 0.85) that
// the document names at least twice, or names in its title or a heading.
// Dropped: the user's own name, their project names, entries they hid, one-word person names
// the user has no entry for yet ("John", "Louis": too vague to start a new person), and
// fragments under two letters.
// In link-only documents (AI research notes full of public figures and big companies) a name is
// kept only when the user's graph already has it, so research adds links, not new entries.
// A one-word person name that is the first or last word of exactly one fuller person name in the
// same document counts toward that person ("Coogan" → "John Coogan").
//
// The model often cuts a name short or splits it: "Wayne Strategies" comes back as the person
// "Wayne" plus the organization "Strategies". Two repairs run before anything is counted:
// adjacent spans are joined when a complete name corroborates them, and a span that sits inside
// a longer name the user already has an entry for grows to that name and takes that entry's
// kind. A name already in the graph needs less model confidence (it was confirmed before) and
// is never dropped for also being a project name ("Wayne Strategies" the project and the firm).
//
// A nickname written inside a name (Matt “Solo” Solowynsky, in quote marks or brackets) splits
// it too: the model returns "Matt “Solo" plus "Solowynsky", or three separate names. The pieces
// are joined across the nickname, the person's name is saved without it ("Matt Solowynsky"), and
// a quote mark left inside a person's name cuts the name there.
//
// Every string comparison here is on the model's own output (or on structured names from the
// database), never a word list deciding what text means.

import {
	type KnowledgeWriteBatch,
	addsWords,
	normalizeKnowledgeName
} from '@buildos/shared-agent-ops/knowledge';
import type { NerSpan } from './documentNer';

export const DOCUMENT_ENTITY_MIN_SCORE = 0.85;
export const DOCUMENT_ENTITY_MIN_MENTIONS = 2;

export interface DocumentEntityContext {
	/** The user's name(s): full names, and the is_self entry's name. */
	selfNames: string[];
	/** Names of the user's projects. */
	projectNames: string[];
	/** Names of entries the user hid. */
	hiddenNames: string[];
	/** Normalized names of the user's existing private people (one-word names may reuse these). */
	knownPeople: Set<string>;
	/** The user's active people and organizations (not their own entry): names to complete. */
	knownNames?: Array<{ kind: 'person' | 'org'; name: string }>;
	/** `${kind}|${normalized name}` of every active entry. */
	existing?: Set<string>;
}

/** Model confidence a name already in the user's graph needs (new names need the full bar). */
export const DOCUMENT_ENTITY_KNOWN_MIN_SCORE = 0.5;

export interface DocumentEntityCandidate {
	kind: 'person' | 'org';
	name: string;
	mentions: number;
	inHeading: boolean;
	score: number;
	/** Words around the first mention. */
	quote: string;
	/** The name as the document writes it when a nickname sits inside: Matt “Solo” Solowynsky. */
	writtenAs?: string[];
}

export type DocumentEntityDropReason =
	| 'self'
	| 'project'
	| 'hidden'
	| 'low_confidence'
	| 'one_mention'
	| 'first_name_only'
	| 'not_in_graph';

export interface DocumentEntityPick {
	kept: DocumentEntityCandidate[];
	dropped: Array<{ kind: 'person' | 'org'; name: string; reason: DocumentEntityDropReason }>;
}

/** Trim edge punctuation and a possessive the model kept inside the span. */
export function tidyEntityName(text: string): string {
	return (
		text
			.replace(/\s+/g, ' ')
			.replace(/^[^\p{L}\p{N}]+/u, '')
			.replace(/['’]s$/u, '')
			.replace(/[^\p{L}\p{N}.)]+$/u, '')
			// A sentence's full stop, not an abbreviation's ("Inc.", "Jr.").
			.replace(/^(.*\p{L}{4,})\.$/u, '$1')
			.trim()
	);
}

// A nickname in quote marks or brackets between two words of a name, with the space before it:
// the “Solo” of Matt “Solo” Solowynsky. An apostrophe inside a word (O'Brien, D'Angelo) has no
// space before it, so it never opens one. Characters of a name, never what the words mean.
const NICKNAME =
	/(?<=[\p{L}\p{N}.]) (?:["“”][^"“”\n]{1,40}["“”]|['‘’][^'‘’\n]{1,40}['‘’]|\([^()\n]{1,40}\))(?= \p{L})/u;
const NICKNAMES = new RegExp(NICKNAME.source, 'gu');
// A quote mark still inside a person's name: any double one, or a single one that opens a word of
// two letters or more (O'Brien, D'Angelo and 't Hooft keep their apostrophes).
const STRAY_QUOTE = /["“”]|(?<![\p{L}\p{N}])['‘’](?=\p{L}{2})/u;

/**
 * A person's name: tidied, without a nickname written inside it ("Matt “Solo” Solowynsky" →
 * "Matt Solowynsky"), and cut at a quote mark that is left ("Matt “Solo" → "Matt"). People only:
 * an organization's name may really contain quote marks or brackets.
 */
export function tidyPersonName(text: string): string {
	const name = tidyEntityName(text).replace(NICKNAMES, '');
	const stray = name.search(STRAY_QUOTE);
	return stray < 0 ? name : tidyEntityName(name.slice(0, stray));
}

function quoteAround(chunk: string, start: number, end: number): string {
	const from = Math.max(0, start - 80);
	const to = Math.min(chunk.length, end + 80);
	return `${from > 0 ? '…' : ''}${chunk.slice(from, to).replace(/\s+/g, ' ').trim()}${to < chunk.length ? '…' : ''}`;
}

const WORD = /[\p{L}\p{N}]/u;
const isWordChar = (c: string | undefined) => Boolean(c) && WORD.test(c!);

/** Every place `needle` appears in `haystack` on word boundaries, any case. */
function wordSpans(haystack: string, needle: string): Array<{ start: number; end: number }> {
	const out: Array<{ start: number; end: number }> = [];
	const lower = haystack.toLowerCase();
	const target = needle.toLowerCase();
	if (!target || lower.length !== haystack.length) return out;
	for (let at = lower.indexOf(target); at !== -1; at = lower.indexOf(target, at + 1)) {
		const end = at + target.length;
		if (!isWordChar(haystack[at - 1]) && !isWordChar(haystack[end]))
			out.push({ start: at, end });
	}
	return out;
}

/**
 * Join person/organization spans the model split with a single space between them ("Wayne" +
 * "Strategies"). The joined span is an organization when either piece was one, and carries the
 * mean probability (a weak piece keeps the whole name honest).
 */
export function joinSplitNames(
	spans: NerSpan[],
	chunks: string[],
	known: DocumentEntityContext['knownNames'] = []
): NerSpan[] {
	const knownKinds = new Map<string, Set<string>>();
	for (const entry of known) {
		const key = normalizeKnowledgeName(entry.name);
		const kinds = knownKinds.get(key) ?? new Set<string>();
		kinds.add(entry.kind);
		knownKinds.set(key, kinds);
	}
	const attested = new Map<string, Set<string>>();
	const add = (name: string, type: string) => {
		const key = normalizeKnowledgeName(name);
		const types = attested.get(key) ?? new Set<string>();
		types.add(type);
		attested.set(key, types);
	};
	for (const span of spans)
		if (span.type === 'PER' || span.type === 'ORG') add(span.text, span.type);
	for (const entry of known) add(entry.name, entry.kind === 'person' ? 'PER' : 'ORG');
	const sorted = [...spans].sort((a, b) => a.chunk - b.chunk || a.start - b.start);
	const out: NerSpan[] = [];
	for (const span of sorted) {
		const prev = out[out.length - 1];
		const entire = (chunks[span.chunk] ?? '').slice(prev?.start ?? span.start, span.end);
		const types = attested.get(normalizeKnowledgeName(entire));
		const named = (s: NerSpan) => s.type === 'PER' || s.type === 'ORG';
		if (
			prev &&
			types?.size &&
			(knownKinds.get(normalizeKnowledgeName(entire))?.size === 1 ||
				!(
					knownKinds.has(normalizeKnowledgeName(prev.text)) &&
					knownKinds.has(normalizeKnowledgeName(span.text))
				)) &&
			named(prev) &&
			named(span) &&
			prev.chunk === span.chunk &&
			(chunks[span.chunk] ?? '').slice(prev.end, span.start) === ' '
		) {
			const chunk = chunks[span.chunk] ?? '';
			out[out.length - 1] = {
				type:
					types.has('ORG') &&
					(types.size === 1 || prev.type === 'ORG' || span.type === 'ORG')
						? 'ORG'
						: 'PER',
				text: chunk.slice(prev.start, span.end),
				score: (prev.score + span.score) / 2,
				chunk: span.chunk,
				start: prev.start,
				end: span.end,
				...(prev.known || span.known ? { known: true } : {})
			};
			continue;
		}
		out.push(span);
	}
	return out;
}

/**
 * Join a person's first and last name written around a nickname (Matt “Solo” Solowynsky), which
 * the model returns as "Matt “Solo" plus "Solowynsky", or as three separate names. The joined
 * span covers every character as written; tidyPersonName takes the nickname out of the name.
 * The last name must be a person span of the model's, or finish a person the user already has.
 * Around quote marks the model must also have marked a name inside them; around brackets (or
 * failing that) the whole name must be attested by a span elsewhere in the document or an
 * existing entry: "Matt (Acme) Sarah" is two people.
 */
export function joinNicknamedNames(
	spans: NerSpan[],
	chunks: string[],
	known: DocumentEntityContext['knownNames'] = []
): NerSpan[] {
	const people = known
		.filter((entry) => entry.kind === 'person')
		.map((entry) => normalizeKnowledgeName(entry.name));
	const attested = new Set(people);
	for (const span of spans)
		if (span.type === 'PER') attested.add(normalizeKnowledgeName(tidyEntityName(span.text)));
	const sorted = [...spans].sort((a, b) => a.chunk - b.chunk || a.start - b.start);
	const out: NerSpan[] = [];
	let joined: NerSpan | null = null;
	for (const span of sorted) {
		// The nickname and the last name, now inside the joined span.
		if (joined && span.chunk === joined.chunk && span.start < joined.end) continue;
		const chunk = chunks[span.chunk] ?? '';
		const nick =
			span.type === 'PER' ? NICKNAME.exec(chunk.slice(span.start, span.end + 50)) : null;
		// The space before the opening mark, and the first letter after the closing one.
		const from = span.start + (nick?.index ?? 0);
		const lastStart = from + (nick?.[0].length ?? 0) + 1;
		if (!nick || from > span.end || span.end > lastStart) {
			out.push(span);
			continue;
		}
		const last = sorted.find(
			(s) =>
				s.type === 'PER' &&
				s.chunk === span.chunk &&
				s.start > span.start &&
				s.start <= lastStart &&
				s.end > lastStart
		);
		let end = last?.end ?? 0;
		if (!last) {
			const first = normalizeKnowledgeName(chunk.slice(span.start, from));
			for (const name of people) {
				if (!name.startsWith(first + ' ')) continue;
				const rest = name.slice(first.length + 1);
				const to = lastStart + rest.length;
				if (
					to > end &&
					chunk.slice(lastStart, to).toLowerCase() === rest &&
					!isWordChar(chunk[to])
				)
					end = to;
			}
		}
		const text = chunk.slice(span.start, end);
		// Quote marks hold a nickname when the model marked a name inside them (any label):
		// Matt "Solo" Solowynsky, never the two people of: ask Matt "why" Sarah Jones left.
		const marked =
			!nick[0].startsWith(' (') &&
			sorted.some(
				(s) => s.chunk === span.chunk && s.end > from + 2 && s.start < lastStart - 2
			);
		if (!end || !(marked || attested.has(normalizeKnowledgeName(tidyPersonName(text))))) {
			out.push(span);
			continue;
		}
		joined = {
			type: 'PER',
			text,
			score: last ? (span.score + last.score) / 2 : span.score,
			chunk: span.chunk,
			start: span.start,
			end,
			...(!last || span.known || last.known ? { known: true } : {})
		};
		out.push(joined);
	}
	return out;
}

/**
 * Grow each span to the longest name the user already has that is written around it ("Strategies"
 * inside "Wayne Strategies"), taking that entry's kind; a span that already is such a name takes
 * its kind too. Spans swallowed by one grown name collapse into it. Organizations, people and the
 * model's MISC label all qualify (it called "Fortress" MISC inside "Fortress Training").
 */
export function completeKnownNames(
	spans: NerSpan[],
	chunks: string[],
	known: Array<{ kind: 'person' | 'org'; name: string }>
): NerSpan[] {
	if (!known.length) return spans;
	const names = known
		.map((k) => ({ ...k, key: normalizeKnowledgeName(k.name) }))
		.filter((k) => k.key.replace(/[^\p{L}]/gu, '').length >= 2);
	const kinds = new Map<string, Set<string>>();
	for (const n of names) {
		const set = kinds.get(n.key) ?? new Set<string>();
		set.add(n.kind);
		kinds.set(n.key, set);
	}
	const out: NerSpan[] = [];
	for (const span of spans) {
		const chunk = chunks[span.chunk] ?? '';
		const key = normalizeKnowledgeName(tidyEntityName(span.text));
		if (!key) {
			out.push(span);
			continue;
		}
		let best: { start: number; end: number; kind: 'person' | 'org' } | null = null;
		for (const name of names) {
			if (
				kinds.get(name.key)!.size > 1 &&
				(name.kind === 'org' ? 'ORG' : 'PER') !== span.type
			)
				continue;
			if (name.key.length < key.length || !wordSpans(name.key, key).length) continue;
			for (const at of wordSpans(chunk, name.name.trim())) {
				if (at.start > span.start || at.end < span.end) continue;
				const longer = at.end - at.start > span.end - span.start;
				// Same length is a retype, but never of a place: "trip to Jordan" isn't the
				// person Jordan. Longer must add a word, not just "'s" or a period.
				if (!longer && span.type === 'LOC') continue;
				if (longer && !addsWords(chunk, span, at)) continue;
				if (!best || at.end - at.start > best.end - best.start)
					best = { ...at, kind: name.kind };
			}
		}
		if (!best) {
			out.push(span);
			continue;
		}
		const grown: NerSpan = {
			type: best.kind === 'person' ? 'PER' : 'ORG',
			text: chunk.slice(best.start, best.end),
			score: span.score,
			chunk: span.chunk,
			start: best.start,
			end: best.end,
			known: true
		};
		const last = out[out.length - 1];
		if (
			last &&
			last.chunk === grown.chunk &&
			last.start === grown.start &&
			last.end === grown.end &&
			last.type === grown.type
		) {
			last.score = Math.max(last.score, grown.score);
			continue;
		}
		out.push(grown);
	}
	return out;
}

export function pickDocumentEntities(
	spans: NerSpan[],
	chunks: string[],
	headings: string[],
	context: DocumentEntityContext,
	options: {
		minScore?: number;
		minMentions?: number;
		/**
		 * Link-only documents (AI research notes): keep only names already in the user's graph,
		 * as `${kind}|${normalized name}`, and never one-word person names.
		 */
		onlyExisting?: Set<string>;
	} = {}
): DocumentEntityPick {
	const minScore = options.minScore ?? DOCUMENT_ENTITY_MIN_SCORE;
	const minMentions = options.minMentions ?? DOCUMENT_ENTITY_MIN_MENTIONS;
	const dropped: DocumentEntityPick['dropped'] = [];

	type Group = {
		name: string;
		mentions: number;
		kind: 'person' | 'org';
		scores: number[];
		first: NerSpan;
		known: boolean;
		writtenAs: Set<string>;
	};
	const repaired = completeKnownNames(
		joinNicknamedNames(
			joinSplitNames(spans, chunks, context.knownNames),
			chunks,
			context.knownNames
		),
		chunks,
		context.knownNames ?? []
	);
	const groups = new Map<string, Group>();
	for (const span of repaired) {
		if (span.type !== 'PER' && span.type !== 'ORG') continue;
		const written = tidyEntityName(span.text);
		const name = span.type === 'PER' ? tidyPersonName(span.text) : written;
		if (name.replace(/[^\p{L}]/gu, '').length < 2 || name.length > 120) continue;
		const kind = span.type === 'PER' ? 'person' : 'org';
		const key = kind + '|' + normalizeKnowledgeName(name);
		const group: Group = groups.get(key) ?? {
			name,
			kind,
			mentions: 0,
			scores: [],
			first: span,
			known: false,
			writtenAs: new Set<string>()
		};
		// Only when the nickname was taken out whole, never for a name cut at a stray quote.
		if (name !== written && written.replace(NICKNAMES, '') === name)
			group.writtenAs.add(written);
		group.known ||= Boolean(span.known);
		group.mentions++;
		group.scores.push(span.score);
		groups.set(key, group);
	}
	const fullPeople = [...groups.values()].filter(
		(g) => g.kind === 'person' && normalizeKnowledgeName(g.name).includes(' ')
	);
	for (const [key, group] of groups) {
		const short = normalizeKnowledgeName(group.name);
		if (group.kind !== 'person' || short.includes(' ')) continue;
		const owners = fullPeople.filter((g) => {
			const words = normalizeKnowledgeName(g.name).split(' ');
			return words[0] === short || words[words.length - 1] === short;
		});
		if (owners.length === 1 && !context.knownPeople.has(short)) {
			owners[0]!.mentions += group.mentions;
			owners[0]!.scores.push(...group.scores);
			groups.delete(key);
		}
	}

	const shortOwners = new Map<string, number>();
	for (const entry of context.knownNames ?? []) {
		if (entry.kind !== 'person') continue;
		const words = normalizeKnowledgeName(entry.name).split(' ');
		for (const word of new Set([words[0]!, words[words.length - 1]!]))
			shortOwners.set(word, (shortOwners.get(word) ?? 0) + 1);
	}
	const self = new Set<string>();
	for (const name of context.selfNames) {
		const key = normalizeKnowledgeName(name);
		if (!key) continue;
		self.add(key);
		for (const word of key.split(' ')) if (word.length > 1) self.add(word);
	}
	const projects = new Set(context.projectNames.map(normalizeKnowledgeName).filter(Boolean));
	const hidden = new Set(context.hiddenNames.map(normalizeKnowledgeName).filter(Boolean));
	const headingText = headings.map((h) => normalizeKnowledgeName(h));

	const kept: DocumentEntityCandidate[] = [];
	for (const group of groups.values()) {
		const { kind } = group;
		const key = normalizeKnowledgeName(group.name);
		const score = group.scores.reduce((a, b) => a + b, 0) / group.scores.length;
		const name = group.name;
		const drop = (reason: DocumentEntityDropReason) => dropped.push({ kind, name, reason });
		if (self.has(key)) {
			drop('self');
			continue;
		}
		const inGraph = context.existing?.has(`${kind}|${key}`) ?? false;
		// A project name is dropped unless the user already keeps it as an entry (their firm).
		if (projects.has(key) && !inGraph) {
			drop('project');
			continue;
		}
		if (hidden.has(key)) {
			drop('hidden');
			continue;
		}
		if (score < (group.known || inGraph ? DOCUMENT_ENTITY_KNOWN_MIN_SCORE : minScore)) {
			drop('low_confidence');
			continue;
		}
		if (
			kind === 'person' &&
			!key.includes(' ') &&
			(options.onlyExisting ||
				(!context.knownPeople.has(key) && (shortOwners.get(key) ?? 0) < 2))
		) {
			drop('first_name_only');
			continue;
		}
		if (options.onlyExisting && !options.onlyExisting.has(`${kind}|${key}`)) {
			drop('not_in_graph');
			continue;
		}
		const spellings = [key, ...[...group.writtenAs].map(normalizeKnowledgeName)];
		const inHeading = headingText.some((heading) =>
			spellings.some((spelling) => containsWords(heading, spelling))
		);
		if (group.mentions < minMentions && !inHeading) {
			drop('one_mention');
			continue;
		}
		const chunk = chunks[group.first.chunk] ?? '';
		kept.push({
			kind,
			name,
			mentions: group.mentions,
			inHeading,
			score,
			quote: quoteAround(chunk, group.first.start, group.first.end),
			...(group.writtenAs.size ? { writtenAs: [...group.writtenAs] } : {})
		});
	}
	kept.sort((a, b) => b.mentions - a.mentions || a.name.localeCompare(b.name));
	return { kept, dropped };
}

/** `needle` appears in `haystack` on word boundaries (both already normalized). */
function containsWords(haystack: string, needle: string): boolean {
	let from = 0;
	for (;;) {
		const at = haystack.indexOf(needle, from);
		if (at < 0) return false;
		const before = at === 0 ? '' : haystack[at - 1]!;
		const after = haystack[at + needle.length] ?? '';
		const edge = (c: string) => !c || !/[\p{L}\p{N}]/u.test(c);
		if (edge(before) && edge(after)) return true;
		from = at + 1;
	}
}

/**
 * The knowledge write for one document: each kept name becomes (or reuses) a private entry
 * linked to the document with the words around its first mention. No source row: a document
 * mention backs no fact, and links are idempotent, so re-reading a document writes nothing new.
 */
export function planDocumentEntityKnowledge(
	doc: { id: string },
	kept: DocumentEntityCandidate[]
): KnowledgeWriteBatch {
	return {
		entities: kept.map((candidate, i) => ({
			ref: `d${i}`,
			kind: candidate.kind,
			name: candidate.name
		})),
		facts: [],
		links: kept.map((candidate, i) => ({
			entity: `d${i}`,
			record_kind: 'document' as const,
			record_id: doc.id,
			quote: candidate.quote.slice(0, 1000)
		}))
	};
}
