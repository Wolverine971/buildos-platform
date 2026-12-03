// packages/shared-agent-ops/src/knowledge/tidy.ts
//
// "Tidy up around one entry" (tasker 174): from one organization, find the saved entries that
// are the same thing under another name, the ones that belong under it, the ones saved by
// mistake, and propose all of it on one screen for the owner to approve.
//
// How it knows:
//   1. A free net gathers candidates: shared name words, look-alike names, shared records,
//      shared people, and what is already filed under it. It decides nothing.
//   2. A model reads the owner's full list of organization names and picks the ones that are the
//      same thing or a part of it ("USMC" and "Marine Corps" share no word). The free net is
//      cast again around each entry the model called the same.
//   3. A model reads every candidate with one line from the owner's records and gives each one
//      verdict. Its answer may only point at numbers on the list it was shown.
//   4. Optionally, a model proposes clearer names for abbreviations and ALL CAPITALS names.
//
// Measured 2026-12-02 on four real families (224 candidates) with the `fast` profile: no wrong
// merge, about $0.002 a run. Names were the weak part (one wrong expansion in five), so name
// and hide suggestions are offered unticked. Nothing here writes: tidy-store.ts applies a
// proposal the owner approved.
//
// This file has no I/O. The caller supplies the rows and the model.

import { KNOWLEDGE_UUID_PATTERN, domainOf } from './normalize';
import { buildOrgIndex, type OrgIndex } from './similar-orgs';

/** The most candidates one sort will carry. A hub entry shares records with far more. */
export const TIDY_MAX_CANDIDATES = 90;
/** The most organization names the gather read is shown. */
export const TIDY_MAX_NAMES = 4000;
/** Entries the model called "the same" that get their own cast of the free net. */
const TIDY_SECOND_CASTS = 6;
const CONTEXT_CHARS = 170;
/** A name word shared by more organizations than this ties nothing together. */
const COMMON_WORD_LIMIT = 12;
export const TIDY_APPLY_LIMITS = { merges: 12, perMerge: 25, file: 120, rename: 60, hide: 60 };

export interface TidyOrg {
	id: string;
	name: string;
}

export interface TidyGraphRows {
	orgs: TidyOrg[];
	/** The owner's active or suggested links: works_at, member_of, educated_at, part_of, alias. */
	facts: Array<{
		entity_id: string;
		object_entity_id: string | null;
		predicate: string;
		value_text: string | null;
	}>;
	links: Array<{
		entity_id: string;
		record_kind: string;
		record_id: string;
		quote: string | null;
	}>;
}

export interface TidyGraph {
	/** Sorted by name; the gather read numbers them in this order. */
	orgs: TidyOrg[];
	byId: Map<string, TidyOrg>;
	aliasesOf: Map<string, string[]>;
	parentsOf: Map<string, string[]>;
	childrenOf: Map<string, string[]>;
	peopleOf: Map<string, Set<string>>;
	orgsOfPerson: Map<string, Set<string>>;
	recordsOf: Map<string, Set<string>>;
	orgsOfRecord: Map<string, Set<string>>;
	quotesOf: Map<string, string[]>;
	index: OrgIndex;
	/** In how many organization names each word appears. */
	wordCounts: Map<string, number>;
	/**
	 * Titles of records, keyed "kind:id", for entries whose saved lines only repeat their name
	 * ("Advanced" saved from a task). Filled by `proposeTidy` when the caller can read them.
	 */
	recordInfo: Map<string, TidyRecordInfo>;
}

/** What a record is called and which project it sits in. */
export interface TidyRecordInfo {
	kind: string;
	title: string;
	project: string | null;
}

/** Words of a name field, compared whole. The same folding similar-orgs.ts uses. */
function wordsOf(name: string): string[] {
	return name
		.normalize('NFD')
		.replace(/\p{M}+/gu, '')
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim()
		.split(' ')
		.filter(Boolean);
}

/** Words that say what kind of organization it is, never which one. */
const GENERIC_WORDS = new Set(
	(
		'the of and for a an in at us u s usa united states inc llc ltd co corp company corporation ' +
		'group service services solutions management consulting consultants partners associates ' +
		'technologies technology systems international global national american enterprises ' +
		'holdings industries capital financial network'
	).split(' ')
);

function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
	const list = map.get(key);
	if (list) list.push(value);
	else map.set(key, [value]);
}
function addTo<K, V>(map: Map<K, Set<V>>, key: K, value: V): void {
	const set = map.get(key);
	if (set) set.add(value);
	else map.set(key, new Set([value]));
}

export function buildTidyGraph(rows: TidyGraphRows): TidyGraph {
	const orgs = [...rows.orgs].sort(
		(a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1)
	);
	const byId = new Map(orgs.map((org) => [org.id, org]));
	const graph: TidyGraph = {
		orgs,
		byId,
		aliasesOf: new Map(),
		parentsOf: new Map(),
		childrenOf: new Map(),
		peopleOf: new Map(),
		orgsOfPerson: new Map(),
		recordsOf: new Map(),
		orgsOfRecord: new Map(),
		quotesOf: new Map(),
		index: buildOrgIndex(orgs),
		wordCounts: new Map(),
		recordInfo: new Map()
	};
	for (const org of orgs)
		for (const word of new Set(wordsOf(org.name)))
			graph.wordCounts.set(word, (graph.wordCounts.get(word) ?? 0) + 1);
	for (const fact of rows.facts) {
		if (fact.predicate === 'alias') {
			if (fact.value_text?.trim() && byId.has(fact.entity_id))
				pushTo(graph.aliasesOf, fact.entity_id, fact.value_text.trim());
		} else if (fact.predicate === 'part_of') {
			const parent = fact.object_entity_id;
			if (
				parent &&
				parent !== fact.entity_id &&
				byId.has(fact.entity_id) &&
				byId.has(parent)
			) {
				pushTo(graph.parentsOf, fact.entity_id, parent);
				pushTo(graph.childrenOf, parent, fact.entity_id);
			}
		} else if (fact.object_entity_id && byId.has(fact.object_entity_id)) {
			addTo(graph.peopleOf, fact.object_entity_id, fact.entity_id);
			addTo(graph.orgsOfPerson, fact.entity_id, fact.object_entity_id);
		}
	}
	for (const link of rows.links) {
		if (!byId.has(link.entity_id)) continue;
		const key = `${link.record_kind}:${link.record_id}`;
		addTo(graph.recordsOf, link.entity_id, key);
		addTo(graph.orgsOfRecord, key, link.entity_id);
		if (link.quote) pushTo(graph.quotesOf, link.entity_id, link.quote);
	}
	return graph;
}

/** Everything `id` sits under, nearest first. Loop-safe. */
export function tidyAncestors(graph: TidyGraph, id: string): string[] {
	const seen = new Set<string>([id]);
	const out: string[] = [];
	const queue = [...(graph.parentsOf.get(id) ?? [])];
	while (queue.length && out.length < 200) {
		const at = queue.shift()!;
		if (seen.has(at)) continue;
		seen.add(at);
		out.push(at);
		queue.push(...(graph.parentsOf.get(at) ?? []));
	}
	return out;
}

const RECORD_LABEL: Record<string, string> = {
	task: 'Task',
	document: 'Document',
	project: 'Project',
	goal: 'Goal'
};

/** "Task in The Cadre: Shoot footage for every course page (Foundation, Advanced, Performance)". */
function recordLine(info: TidyRecordInfo): string {
	const label = RECORD_LABEL[info.kind] ?? 'Record';
	const title = info.title.replace(/\s+/g, ' ').trim();
	return info.project && info.kind !== 'project'
		? `${label} in ${info.project}: ${title}`
		: `${label}: ${title}`;
}

const clip = (text: string) =>
	text.length > CONTEXT_CHARS ? `${text.slice(0, CONTEXT_CHARS)}…` : text;

/**
 * The line from the owner's records that says most: the longest that is more than the name.
 * When every saved line only repeats the name ("Advanced" saved from a task title), the record
 * it came from and its project stand in, if the caller supplied them.
 */
export function tidyContext(graph: TidyGraph, id: string): string | null {
	const org = graph.byId.get(id);
	if (!org) return null;
	const best = (graph.quotesOf.get(id) ?? [])
		.map((quote) => quote.replace(/\s+/g, ' ').trim())
		.filter((quote) => quote.length > org.name.length + 12)
		.sort((a, b) => b.length - a.length)[0];
	if (best) return clip(best);
	for (const key of graph.recordsOf.get(id) ?? []) {
		const info = graph.recordInfo.get(key);
		if (info?.title.trim()) return clip(recordLine(info));
	}
	return null;
}

/** How many records of one entry are described. An entry with more is never "home". */
const DESCRIBED_PER_ENTRY = 3;

/** Records worth describing: the first few of each entry, tasks, documents, goals and projects. */
export function tidyRecordsToDescribe(
	graph: TidyGraph,
	ids: readonly string[],
	perEntry = DESCRIBED_PER_ENTRY
) {
	const keys = new Set<string>();
	for (const id of ids) {
		let taken = 0;
		for (const key of graph.recordsOf.get(id) ?? []) {
			if (taken >= perEntry) break;
			if (!RECORD_LABEL[key.slice(0, key.indexOf(':'))]) continue;
			keys.add(key);
			taken += 1;
		}
	}
	return [...keys];
}

/**
 * The free net: add to `found` every organization tied to `centerId` by filing, a look-alike
 * name, a rare shared name word, a shared record or a shared person. It gathers, it never
 * decides. `seedId` is never added.
 */
export function castTidyNet(
	graph: TidyGraph,
	seedId: string,
	centerId: string,
	found: Map<string, string[]>,
	via = ''
): void {
	const center = graph.byId.get(centerId);
	if (!center) return;
	const add = (id: string, why: string) => {
		if (id === seedId || !graph.byId.has(id)) return;
		pushTo(found, id, `${via}${why}`);
	};
	for (const id of tidyAncestors(graph, centerId)) add(id, 'it is filed under this');
	const below = [...(graph.childrenOf.get(centerId) ?? [])];
	const seenBelow = new Set<string>([centerId]);
	for (let i = 0; i < below.length && i < 500; i++) {
		const id = below[i]!;
		if (seenBelow.has(id)) continue;
		seenBelow.add(id);
		add(id, 'already filed under it');
		below.push(...(graph.childrenOf.get(id) ?? []));
	}
	for (const match of graph.index.similarTo(centerId, { limit: 40 }))
		add(match.id, `name look-alike (${match.rule})`);
	const words = new Set(
		[center.name, ...(graph.aliasesOf.get(centerId) ?? [])]
			.flatMap(wordsOf)
			.filter(
				(word) =>
					word.length >= 4 &&
					!GENERIC_WORDS.has(word) &&
					(graph.wordCounts.get(word) ?? 0) <= COMMON_WORD_LIMIT
			)
	);
	if (words.size)
		for (const org of graph.orgs) {
			const hit = [...new Set(wordsOf(org.name).filter((word) => words.has(word)))];
			if (hit.length) add(org.id, `name has "${hit.join('", "')}"`);
		}
	const sharedRecords = new Map<string, number>();
	for (const record of graph.recordsOf.get(centerId) ?? [])
		for (const other of graph.orgsOfRecord.get(record) ?? [])
			sharedRecords.set(other, (sharedRecords.get(other) ?? 0) + 1);
	for (const [id, count] of sharedRecords) add(id, `same record x${count}`);
	const sharedPeople = new Map<string, number>();
	for (const person of graph.peopleOf.get(centerId) ?? [])
		for (const other of graph.orgsOfPerson.get(person) ?? [])
			sharedPeople.set(other, (sharedPeople.get(other) ?? 0) + 1);
	for (const [id, count] of sharedPeople) add(id, `shares ${count} people`);
}

export interface TidyPrompt {
	system: string;
	user: string;
}

/** "Task in The Cadre: Shoot footage …" for the first described record of an entry. */
export function tidySource(graph: TidyGraph, id: string): string | null {
	for (const key of graph.recordsOf.get(id) ?? []) {
		const info = graph.recordInfo.get(key);
		if (info?.title.trim()) return clip(recordLine(info));
	}
	return null;
}

/**
 * Whether every record an entry was saved from is described and sits in a project named like the
 * seed (its name or another name of it). Compares name fields, nothing else.
 */
export function tidyIsHome(graph: TidyGraph, seedId: string, id: string): boolean {
	const seed = graph.byId.get(seedId);
	const records = graph.recordsOf.get(id);
	if (!seed || !records?.size || records.size > DESCRIBED_PER_ENTRY) return false;
	const homes = new Set(
		[seed.name, ...(graph.aliasesOf.get(seedId) ?? [])].map((name) => wordsOf(name).join(' '))
	);
	for (const key of records) {
		const info = graph.recordInfo.get(key);
		const project = info?.kind === 'project' ? info.title : info?.project;
		if (!project || !homes.has(wordsOf(project).join(' '))) return false;
	}
	return true;
}

/** Read 1: the entry plus every organization name. The wording is the one measured on 2026-12-02. */
export function tidyGatherPrompt(graph: TidyGraph, seedId: string): TidyPrompt {
	const seed = graph.byId.get(seedId)!;
	const aliases = graph.aliasesOf.get(seedId) ?? [];
	const context = tidyContext(graph, seedId);
	const system = [
		'You help one person tidy their private address book of organizations.',
		'You get one ENTRY and a numbered list of every organization name they have saved.',
		'Return the numbers of the names that are, judging from the name alone:',
		'- "same": the same organization as the ENTRY under another name, spelling or abbreviation;',
		'- "part": a unit, branch, school, program, course, class, office or sub-group that belongs to the ENTRY;',
		'- "parent": a larger body the ENTRY belongs to.',
		'Leave out anything that is only in the same field, a competitor, a peer organization, or a business that serves or was founded by its members.',
		'When a name is an abbreviation you recognise as belonging to the ENTRY, include it. When unsure, leave it out.',
		'Answer as JSON: {"related":[{"n":12,"relation":"same"}]}'
	].join('\n');
	const user = [
		`ENTRY: ${seed.name}`,
		aliases.length ? `Also known as: ${aliases.join('; ')}` : null,
		context ? `A line from their records: "${context}"` : null,
		'',
		'NAMES:',
		...graph.orgs.slice(0, TIDY_MAX_NAMES).map((org, index) => `${index + 1}. ${org.name}`)
	]
		.filter((line) => line !== null)
		.join('\n');
	return { system, user };
}

export interface TidyGathered {
	/** Entries the name read called the same organization as the entry. */
	same: string[];
	/** Every entry it picked, with what it called the relation. */
	related: Array<{ id: string; relation: string }>;
}

/** Keep only what points at a number on the list. Anything else the model said is dropped. */
export function readTidyGather(raw: unknown, graph: TidyGraph, seedId: string): TidyGathered {
	const items = (raw as { related?: unknown } | null)?.related;
	const out: TidyGathered = { same: [], related: [] };
	if (!Array.isArray(items)) return out;
	const seen = new Set<string>();
	for (const item of items as Array<Record<string, unknown>>) {
		const n = item?.n;
		if (typeof n !== 'number' || !Number.isInteger(n)) continue;
		const org = n >= 1 && n <= TIDY_MAX_NAMES ? graph.orgs[n - 1] : undefined;
		if (!org || org.id === seedId || seen.has(org.id)) continue;
		seen.add(org.id);
		const relation = typeof item.relation === 'string' ? item.relation : 'related';
		out.related.push({ id: org.id, relation });
		if (relation === 'same') out.same.push(org.id);
	}
	return out;
}

export interface TidyCandidate extends TidyOrg {
	/** Its number in the sort prompt, from 1. The entry itself is 0. */
	n: number;
	why: string[];
	people: number;
	records: number;
	context: string | null;
	/** The task or document it was saved from, when the caller could read that. */
	source?: string | null;
	/**
	 * Every record it was saved from sits in a project named like the entry (or one of its other
	 * names): "Advanced", saved only from tasks in The Cadre project. Such an entry is never
	 * offered for hiding; it goes to "Not sure" with "File under" instead.
	 */
	home?: boolean;
}

const stripVia = (why: string) => why.replace(/^via .*?: /, '');
function rankOf(why: string[]): number {
	const has = (...starts: string[]) =>
		why.some((reason) => starts.some((start) => stripVia(reason).startsWith(start)));
	return (
		(has('already filed', 'it is filed') ? 8 : 0) +
		(has('the name read') ? 6 : 0) +
		(has('name') ? 4 : 0) +
		(has('shares') ? 2 : 0) +
		Math.min(1.5, why.length * 0.5)
	);
}

/** The strongest candidates first, numbered for the sort. */
export function rankTidyCandidates(
	graph: TidyGraph,
	found: Map<string, string[]>,
	limit = TIDY_MAX_CANDIDATES
): TidyCandidate[] {
	return [...found.entries()]
		.filter(([id]) => graph.byId.has(id))
		.sort(
			(a, b) =>
				rankOf(b[1]) - rankOf(a[1]) ||
				graph.byId.get(a[0])!.name.localeCompare(graph.byId.get(b[0])!.name)
		)
		.slice(0, limit)
		.map(([id, why], index) => ({
			...graph.byId.get(id)!,
			n: index + 1,
			why,
			people: graph.peopleOf.get(id)?.size ?? 0,
			records: graph.recordsOf.get(id)?.size ?? 0,
			context: tidyContext(graph, id)
		}));
}

/**
 * Read 2: one verdict per candidate. The verdict wording is the one measured on 2026-12-02; the
 * measured prompt also asked the sort for clearer names, which it did badly, so those two lines
 * are gone and names are their own read.
 */
export function tidySortPrompt(
	graph: TidyGraph,
	seedId: string,
	candidates: readonly TidyCandidate[]
): TidyPrompt {
	const seed = graph.byId.get(seedId)!;
	const aliases = graph.aliasesOf.get(seedId) ?? [];
	const context = tidyContext(graph, seedId);
	const numberOf = new Map<string, number>(candidates.map((c) => [c.id, c.n]));
	numberOf.set(seedId, 0);
	const system = [
		'You help one person tidy their private address book of organizations.',
		'ENTRY 0 is the organization they are tidying around. Each CANDIDATE is another saved entry that may or may not have anything to do with it. Some were saved by mistake by software that reads their documents.',
		'Give every candidate exactly one verdict:',
		'- "same": it is the same organization as another entry under a different name, spelling or abbreviation. Set "target" to that entry\'s number (0 for the ENTRY).',
		'- "part": it is a unit, branch, school, program, course or class, office or sub-group of another entry. Set "target" to the number of its closest parent on the list (0 for the ENTRY). Prefer a candidate parent over 0 when the name or the context names one. A course or class is often saved under one plain word: "Basics" with from: "Task in Acme Academy: Film every course page (Basics, Masters)" is "part" of Acme Academy, not "not_org".',
		'- "parent": ENTRY 0 belongs to it.',
		'- "not_org": it is not an organization at all: a common word that names nothing in its context, a role, a job title or a fragment of a longer name. A company, product, website, app, government body or place is never "not_org": use "unrelated". A common word whose context shows it is the name of a course, class, team or program of an entry here is "part", not "not_org".',
		'- "unrelated": a real organization that is neither the same as, nor part of, anything here. Sharing a document is not a relation.',
		'- "unsure": you cannot tell from the name and the context.',
		'A wrong "same" destroys data, so use it only when you are certain. A support group, association, alumni network or business connected to an organization is not the organization and not a part of it.',
		'Add "why" in at most eight words for "same", "part" and "not_org" only.',
		'For "not_org" also add "what": one of "word", "role", "job_title", "fragment", "product", "place", "website", "company", "other".',
		'Answer as JSON, one item per candidate, in order: {"items":[{"n":1,"verdict":"part","target":0,"why":"regional office of the company"},{"n":2,"verdict":"unrelated"},{"n":3,"verdict":"not_org","what":"word","why":"common word"}]}'
	].join('\n');
	const line = (c: TidyCandidate) => {
		const filedUnder = (graph.parentsOf.get(c.id) ?? [])
			.map((parent) => numberOf.get(parent))
			.find((n) => n !== undefined);
		return [
			`${c.n}. ${c.name}`,
			`people ${c.people}, records ${c.records}`,
			filedUnder !== undefined ? `already filed under ${filedUnder}` : null,
			c.context ? `context: "${c.context}"` : 'no context',
			c.source && c.source !== c.context ? `from: "${c.source}"` : null
		]
			.filter(Boolean)
			.join(' | ');
	};
	const user = [
		`ENTRY 0: ${seed.name}`,
		aliases.length ? `Also known as: ${aliases.join('; ')}` : null,
		context ? `context: "${context}"` : null,
		'',
		'CANDIDATES:',
		...candidates.map(line)
	]
		.filter((l) => l !== null)
		.join('\n');
	return { system, user };
}

export type TidyVerdict = 'same' | 'part' | 'parent' | 'not_org' | 'unrelated' | 'unsure';
const VERDICTS: readonly TidyVerdict[] = [
	'same',
	'part',
	'parent',
	'not_org',
	'unrelated',
	'unsure'
];

export interface TidyVerdictItem {
	n: number;
	verdict: TidyVerdict;
	/** For "same" and "part": 0 for the entry, or another candidate's number. */
	target: number | null;
	why: string | null;
}

/**
 * What a "not_org" may be and still be offered for hiding. A model that calls something a
 * product, a place, a website or a company has said, in its own structured answer, that it is a
 * real thing: it is left alone, whatever verdict came with it (measured 2026-12-03: the fast
 * model put "Anthropic API", "Jones County" and a web address under "not_org").
 */
const HIDEABLE: ReadonlySet<string> = new Set(['word', 'role', 'job_title', 'fragment']);

/**
 * Validate the sort. An item survives only with a known number and verdict; "same" or "part"
 * needs a target on the list; a "not_org" whose "what" names a real thing is "unrelated". One screen is about one family, so a "same" or "part" that never
 * leads back to the entry (two unrelated candidates that match each other) becomes "unrelated"
 * and is left for its own tidy-up. A candidate the model skipped is "unsure".
 */
export function readTidySort(
	raw: unknown,
	candidates: readonly TidyCandidate[]
): TidyVerdictItem[] {
	const items = (raw as { items?: unknown } | null)?.items;
	const byN = new Map<number, TidyVerdictItem>();
	if (Array.isArray(items))
		for (const entry of items as Array<Record<string, unknown>>) {
			const n = entry?.n;
			if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > candidates.length)
				continue;
			if (byN.has(n) || !VERDICTS.includes(entry.verdict as TidyVerdict)) continue;
			const verdict = entry.verdict as TidyVerdict;
			const points = verdict === 'same' || verdict === 'part';
			const target =
				points &&
				typeof entry.target === 'number' &&
				Number.isInteger(entry.target) &&
				entry.target >= 0 &&
				entry.target <= candidates.length &&
				entry.target !== n
					? entry.target
					: null;
			// An answer without "what" (the older prompt) keeps its verdict.
			const what = typeof entry.what === 'string' ? entry.what : null;
			const realThing = verdict === 'not_org' && what !== null && !HIDEABLE.has(what);
			byN.set(n, {
				n,
				verdict: realThing ? 'unrelated' : points && target === null ? 'unsure' : verdict,
				target,
				why:
					!realThing && typeof entry.why === 'string' && entry.why.trim()
						? entry.why.trim().slice(0, 120)
						: null
			});
		}
	const reachesEntry = (item: TidyVerdictItem): boolean => {
		const seen = new Set<number>();
		for (let at: TidyVerdictItem | undefined = item; at; ) {
			if (at.verdict !== 'same' && at.verdict !== 'part') return false;
			if (at.target === 0) return true;
			if (at.target === null || seen.has(at.n)) return false;
			seen.add(at.n);
			at = byN.get(at.target);
		}
		return false;
	};
	const offFamily = [...byN.values()].filter(
		(item) => (item.verdict === 'same' || item.verdict === 'part') && !reachesEntry(item)
	);
	for (const item of offFamily) {
		item.verdict = 'unrelated';
		item.target = null;
		item.why = null;
	}
	return candidates.map(
		(c) => byN.get(c.n) ?? { n: c.n, verdict: 'unsure' as const, target: null, why: null }
	);
}

/**
 * Whether a saved name is worth asking for a clearer one: an abbreviation or a name in ALL
 * CAPITALS ("SOI", "USMC FIRE SUPPORT BATTALION"). Reads the characters of a name field only.
 */
export function tidyNameIsUnclear(name: string): boolean {
	const letters = name.replace(/[^\p{L}]/gu, '');
	return (
		letters.length >= 2 &&
		letters === letters.toUpperCase() &&
		letters !== letters.toLowerCase()
	);
}

/**
 * Read 3 (optional): clearer names for abbreviations, ALL CAPITALS names and one-word names
 * ("Foundation") in the family.
 */
export function tidyNamesPrompt(seedName: string, entries: readonly TidyCandidate[]): TidyPrompt {
	const system = [
		'You help one person tidy their private address book of organizations.',
		'These saved entries all belong to one organization, named first. Their names are abbreviations, written in ALL CAPITALS, or a single word.',
		'For each entry give "new_name": the name a person would recognise, keeping a known abbreviation in brackets, like "School of Infantry (SOI)". For a name that is only in capitals, give it in normal capitalisation. For a single common word that only makes sense inside the organization (one of its courses, classes, teams or programs), put the organization\'s short name in front, like "Apex Foundations" for the Foundations course of Apex Academy. Leave out an entry whose name is already clear on its own, and one whose abbreviation you do not know. Never invent a name.',
		'Answer as JSON: {"names":[{"n":3,"new_name":"..."}]}'
	].join('\n');
	const user = [
		`ORGANIZATION: ${seedName}`,
		'',
		'ENTRIES:',
		...entries.map((c) => `${c.n}. ${c.name}${c.context ? ` | context: "${c.context}"` : ''}`)
	].join('\n');
	return { system, user };
}

const foldName = (name: string) => wordsOf(name).join(' ');

/** New names keyed by entry id. A name that changes nothing, or is absurdly long, is dropped. */
export function readTidyNames(
	raw: unknown,
	entries: readonly TidyCandidate[]
): Map<string, string> {
	const out = new Map<string, string>();
	const items = (raw as { names?: unknown } | null)?.names;
	if (!Array.isArray(items)) return out;
	const byN = new Map(entries.map((c) => [c.n, c]));
	for (const item of items as Array<Record<string, unknown>>) {
		const entry = typeof item?.n === 'number' ? byN.get(item.n) : undefined;
		const name =
			typeof item?.new_name === 'string' ? item.new_name.replace(/\s+/g, ' ').trim() : '';
		if (!entry || !name || name.length > 120 || out.has(entry.id)) continue;
		if (name === entry.name) continue;
		// "Recon (Recon)" and friends: the brackets only repeat the name.
		if (foldName(name) === `${foldName(entry.name)} ${foldName(entry.name)}`) continue;
		out.set(entry.id, name);
	}
	return out;
}

export interface TidyEntryRef {
	id: string;
	name: string;
	people: number;
	records: number;
}

export interface TidyMergeGroup {
	/** The card the others merge into: the entry itself, or a part of it with its own doubles. */
	keep: TidyEntryRef;
	entries: Array<TidyEntryRef & { why: string | null }>;
	/** The name to give the merged card, one of `keep.name` and the entries' names. */
	suggested_name: string;
}

export interface TidyProposal {
	entity: TidyEntryRef;
	/** How many candidates the sort judged. */
	looked_at: number;
	merges: TidyMergeGroup[];
	file: Array<
		TidyEntryRef & {
			parent_id: string;
			parent_name: string;
			context: string | null;
			why: string | null;
		}
	>;
	/** Entries that belong under it and already are. Nothing to do; shown as a count. */
	already_filed: number;
	/** A model's guess at a clearer name. Offered unticked. */
	rename: Array<{ id: string; name: string; new_name: string }>;
	/** Entries that look saved by mistake. Offered unticked. */
	hide: Array<TidyEntryRef & { context: string | null; why: string | null }>;
	unsure: Array<TidyEntryRef & { context: string | null }>;
	left_alone: number;
	left_alone_sample: string[];
}

/**
 * The name a merged card should carry: the one the owner's records use most, then the one with
 * more words, then the longer. A web address or a bare abbreviation only wins when nothing
 * else is on offer.
 */
export function pickTidyName(options: ReadonlyArray<{ name: string; records: number }>): string {
	const plain = options.filter(
		(option) =>
			!(!/\s/.test(option.name) && option.name.includes('.') && domainOf(option.name)) &&
			!(wordsOf(option.name).length === 1 && tidyNameIsUnclear(option.name))
	);
	const pool = plain.length ? plain : options;
	return [...pool].sort(
		(a, b) =>
			b.records - a.records ||
			wordsOf(b.name).length - wordsOf(a.name).length ||
			b.name.length - a.name.length ||
			a.name.localeCompare(b.name)
	)[0]!.name;
}

export function buildTidyProposal(input: {
	graph: TidyGraph;
	seedId: string;
	candidates: readonly TidyCandidate[];
	items: readonly TidyVerdictItem[];
	names?: ReadonlyMap<string, string>;
}): TidyProposal {
	const { graph, seedId, candidates, items } = input;
	const ref = (id: string): TidyEntryRef => ({
		id,
		name: graph.byId.get(id)!.name,
		people: graph.peopleOf.get(id)?.size ?? 0,
		records: graph.recordsOf.get(id)?.size ?? 0
	});
	const byN = new Map(items.map((item) => [item.n, item]));
	const idOf = (n: number) => (n === 0 ? seedId : candidates[n - 1]!.id);
	/** Follow "same" to the card that survives: the entry, or a candidate judged a part. */
	const survivorOf = (n: number): number => {
		const seen = new Set<number>();
		let at = n;
		while (at !== 0 && !seen.has(at)) {
			seen.add(at);
			const item = byN.get(at);
			if (!item || item.verdict !== 'same' || item.target === null) break;
			at = item.target;
		}
		return at;
	};

	const groups = new Map<number, TidyVerdictItem[]>();
	const proposal: TidyProposal = {
		entity: ref(seedId),
		looked_at: candidates.length,
		merges: [],
		file: [],
		already_filed: 0,
		rename: [],
		hide: [],
		unsure: [],
		left_alone: 0,
		left_alone_sample: []
	};
	for (const item of items) {
		const candidate = candidates[item.n - 1];
		if (!candidate) continue;
		if (item.verdict === 'same') {
			const keep = survivorOf(item.n);
			if (keep === item.n)
				proposal.unsure.push({ ...ref(candidate.id), context: candidate.context });
			else groups.set(keep, [...(groups.get(keep) ?? []), item]);
		} else if (item.verdict === 'part' && item.target !== null) {
			const parentId = idOf(survivorOf(item.target));
			if (parentId === candidate.id) {
				proposal.unsure.push({ ...ref(candidate.id), context: candidate.context });
				continue;
			}
			// Already under it, straight or through something in between, or under a card that is
			// about to be merged into it: nothing to do.
			const ancestors = tidyAncestors(graph, candidate.id);
			const doubles = new Set(
				items
					.filter(
						(other) =>
							other.verdict === 'same' && idOf(survivorOf(other.n)) === parentId
					)
					.map((other) => candidates[other.n - 1]!.id)
			);
			if (ancestors.includes(parentId) || ancestors.some((id) => doubles.has(id))) {
				proposal.already_filed += 1;
				continue;
			}
			// Filing it there must not close a loop the database would refuse anyway.
			if (tidyAncestors(graph, parentId).includes(candidate.id)) {
				proposal.unsure.push({ ...ref(candidate.id), context: candidate.context });
				continue;
			}
			proposal.file.push({
				...ref(candidate.id),
				parent_id: parentId,
				parent_name: graph.byId.get(parentId)!.name,
				context: candidate.context,
				why: item.why
			});
			const newName = input.names?.get(candidate.id);
			if (newName)
				proposal.rename.push({ id: candidate.id, name: candidate.name, new_name: newName });
		} else if (item.verdict === 'not_org' && candidate.home) {
			// Only ever named inside the entry's own project: more likely one of its courses or
			// teams than junk. Never offered for hiding; "Not sure" has "File under" instead.
			proposal.unsure.push({ ...ref(candidate.id), context: candidate.context });
		} else if (item.verdict === 'not_org') {
			proposal.hide.push({ ...ref(candidate.id), context: candidate.context, why: item.why });
		} else if (item.verdict === 'unsure') {
			proposal.unsure.push({ ...ref(candidate.id), context: candidate.context });
		} else {
			proposal.left_alone += 1;
			if (proposal.left_alone_sample.length < 4)
				proposal.left_alone_sample.push(candidate.name);
		}
	}
	// A part that is already filed still deserves its clearer name.
	for (const item of items) {
		const candidate = candidates[item.n - 1];
		const newName = candidate && input.names?.get(candidate.id);
		if (!candidate || !newName || item.verdict !== 'part') continue;
		if (!proposal.rename.some((row) => row.id === candidate.id))
			proposal.rename.push({ id: candidate.id, name: candidate.name, new_name: newName });
	}
	for (const [keepN, members] of [...groups.entries()].sort((a, b) => a[0] - b[0])) {
		const keep = ref(idOf(keepN));
		const entries = members.map((item) => ({
			...ref(candidates[item.n - 1]!.id),
			why: item.why
		}));
		proposal.merges.push({
			keep,
			entries,
			suggested_name: pickTidyName([keep, ...entries])
		});
	}
	return proposal;
}

export type TidyStep = 'gather' | 'sort' | 'names';
/** The caller's model: one capped attempt per step, answering with parsed JSON. */
export type TidyAsk = (step: TidyStep, prompt: TidyPrompt) => Promise<unknown>;
/** The caller's read of record titles, by "kind:id". Free: no model. */
export type TidyDescribe = (keys: string[]) => Promise<Map<string, TidyRecordInfo>>;

/**
 * What a run is doing right now, for the screen that waits on it. Counts and names only: the
 * same things the finished proposal will show.
 */
export type TidyProgress =
	| {
			step: 'scan';
			organizations: number;
			found: number;
			by_name: number;
			by_filing: number;
			by_records: number;
			by_people: number;
	  }
	| { step: 'gather'; state: 'start'; names: number }
	| {
			step: 'gather';
			state: 'done';
			picked: Array<{ name: string; relation: string }>;
			/** How many of those the free net had not found. */
			added: number;
	  }
	| { step: 'widen'; around: string[]; found: number }
	| { step: 'sort'; state: 'start'; candidates: number; names: string[] }
	| {
			step: 'sort';
			state: 'done';
			same: number;
			part: number;
			not_org: number;
			unsure: number;
			unrelated: number;
	  }
	| { step: 'names'; state: 'start'; count: number }
	| { step: 'names'; state: 'done'; count: number };

/**
 * The whole run: free net, name read, second cast, sort, optional names. Two or three model
 * calls. Throws what `ask` throws; the caller decides what a failed read means. `onProgress`
 * hears each step as it starts and ends; a listener that throws is ignored.
 */
export async function proposeTidy(
	graph: TidyGraph,
	seedId: string,
	ask: TidyAsk,
	onProgress?: (progress: TidyProgress) => void,
	describe?: TidyDescribe
): Promise<TidyProposal> {
	if (!graph.byId.has(seedId)) throw new Error('The entry is not one of the organizations');
	const tell = (progress: TidyProgress) => {
		try {
			onProgress?.(progress);
		} catch {
			// The run never depends on who is watching it.
		}
	};
	const found = new Map<string, string[]>();
	castTidyNet(graph, seedId, seedId, found);
	const reasons = [...found.values()];
	const count = (...starts: string[]) =>
		reasons.filter((why) =>
			why.some((reason) => starts.some((start) => reason.startsWith(start)))
		).length;
	tell({
		step: 'scan',
		organizations: graph.orgs.length,
		found: found.size,
		by_name: count('name'),
		by_filing: count('already filed', 'it is filed'),
		by_records: count('same record'),
		by_people: count('shares')
	});
	tell({ step: 'gather', state: 'start', names: Math.min(graph.orgs.length, TIDY_MAX_NAMES) });
	const gathered = readTidyGather(
		await ask('gather', tidyGatherPrompt(graph, seedId)),
		graph,
		seedId
	);
	tell({
		step: 'gather',
		state: 'done',
		picked: gathered.related
			.slice(0, 12)
			.map((pick) => ({ name: graph.byId.get(pick.id)!.name, relation: pick.relation })),
		added: gathered.related.filter((pick) => !found.has(pick.id)).length
	});
	for (const pick of gathered.related)
		pushTo(found, pick.id, `the name read says ${pick.relation}`);
	// "USMC" has five records, "Marine Corps" twelve: the family hangs off the second.
	const around = gathered.same.slice(0, TIDY_SECOND_CASTS);
	for (const id of around)
		castTidyNet(graph, seedId, id, found, `via ${graph.byId.get(id)!.name}: `);
	if (around.length)
		tell({
			step: 'widen',
			around: around.map((id) => graph.byId.get(id)!.name),
			found: found.size
		});
	let candidates = rankTidyCandidates(graph, found);
	if (!candidates.length) return buildTidyProposal({ graph, seedId, candidates, items: [] });
	// An entry saved from a task title has nothing but its name to go on ("Advanced"): show the
	// model the task and its project instead.
	const keys = describe
		? tidyRecordsToDescribe(graph, [seedId, ...candidates.map((c) => c.id)])
		: [];
	if (keys.length) {
		try {
			for (const [key, info] of await describe!(keys)) graph.recordInfo.set(key, info);
			candidates = candidates.map((c) => ({
				...c,
				context: tidyContext(graph, c.id),
				source: tidySource(graph, c.id),
				home: tidyIsHome(graph, seedId, c.id)
			}));
		} catch {
			// Titles are a nicety: without them the sort reads the saved lines alone.
		}
	}
	tell({
		step: 'sort',
		state: 'start',
		candidates: candidates.length,
		names: candidates.slice(0, 24).map((c) => c.name)
	});
	const items = readTidySort(
		await ask('sort', tidySortPrompt(graph, seedId, candidates)),
		candidates
	);
	const tally = (verdict: TidyVerdict) => items.filter((item) => item.verdict === verdict).length;
	tell({
		step: 'sort',
		state: 'done',
		same: tally('same'),
		part: tally('part'),
		not_org: tally('not_org'),
		unsure: tally('unsure'),
		unrelated: tally('unrelated') + tally('parent')
	});
	// A one-word part is only asked about while it is not filed anywhere yet: "Recon", long
	// filed under the Marine Corps, needs no new name.
	const unclear = candidates.filter(
		(c) =>
			items[c.n - 1]?.verdict === 'part' &&
			(tidyNameIsUnclear(c.name) ||
				(wordsOf(c.name).length === 1 && !graph.parentsOf.get(c.id)?.length))
	);
	let names = new Map<string, string>();
	if (unclear.length) {
		tell({ step: 'names', state: 'start', count: unclear.length });
		try {
			names = readTidyNames(
				await ask('names', tidyNamesPrompt(graph.byId.get(seedId)!.name, unclear)),
				unclear
			);
		} catch {
			// Names are a nicety: a failed read costs the suggestions, not the proposal.
		}
		tell({ step: 'names', state: 'done', count: names.size });
	}
	return buildTidyProposal({ graph, seedId, candidates, items, names });
}

export interface TidyApplyInput {
	entity_id: string;
	merges: Array<{ keep_id: string; ids: string[]; name: string | null }>;
	file: Array<{ id: string; parent_id: string }>;
	rename: Array<{ id: string; name: string }>;
	hide: string[];
}

export class TidyInputError extends Error {}

/** Check what the browser sent before any of it reaches the database. */
export function parseTidyApplyInput(body: unknown): TidyApplyInput {
	const fail = (message: string): never => {
		throw new TidyInputError(message);
	};
	const input = (body ?? {}) as Record<string, unknown>;
	const uuid = (value: unknown, what: string): string =>
		typeof value === 'string' && KNOWLEDGE_UUID_PATTERN.test(value)
			? value
			: fail(`${what} is not a valid id`);
	const list = (value: unknown, what: string, max: number): unknown[] => {
		if (value === undefined || value === null) return [];
		if (!Array.isArray(value)) return fail(`${what} must be a list`);
		if (value.length > max) return fail(`Too many ${what} in one go (at most ${max})`);
		return value;
	};
	const name = (value: unknown, what: string): string => {
		const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
		return text && text.length <= 160
			? text
			: fail(`${what} needs a name of up to 160 characters`);
	};
	const out: TidyApplyInput = {
		entity_id: uuid(input.entity_id, 'The entry'),
		merges: list(input.merges, 'merges', TIDY_APPLY_LIMITS.merges).map((raw) => {
			const group = (raw ?? {}) as Record<string, unknown>;
			const keep = uuid(group.keep_id, 'The entry to keep');
			const ids = [
				...new Set(
					list(group.ids, 'entries to merge', TIDY_APPLY_LIMITS.perMerge).map((id) =>
						uuid(id, 'An entry to merge')
					)
				)
			].filter((id) => id !== keep);
			if (!ids.length) fail('A merge needs at least one other entry');
			return {
				keep_id: keep,
				ids,
				name:
					group.name === undefined || group.name === null
						? null
						: name(group.name, 'The merged entry')
			};
		}),
		file: list(input.file, 'filings', TIDY_APPLY_LIMITS.file).map((raw) => {
			const row = (raw ?? {}) as Record<string, unknown>;
			const id = uuid(row.id, 'An entry to file');
			const parent = uuid(row.parent_id, 'The entry to file under');
			if (id === parent) fail('An entry cannot be filed under itself');
			return { id, parent_id: parent };
		}),
		rename: list(input.rename, 'renames', TIDY_APPLY_LIMITS.rename).map((raw) => {
			const row = (raw ?? {}) as Record<string, unknown>;
			return {
				id: uuid(row.id, 'An entry to rename'),
				name: name(row.name, 'A renamed entry')
			};
		}),
		hide: [
			...new Set(
				list(input.hide, 'entries to hide', TIDY_APPLY_LIMITS.hide).map((id) =>
					uuid(id, 'An entry to hide')
				)
			)
		]
	};
	const merged = new Set(out.merges.flatMap((group) => group.ids));
	const kept = new Set(out.merges.map((group) => group.keep_id));
	if ([...kept].some((id) => merged.has(id)))
		fail('An entry cannot be both kept and merged away');
	if (out.hide.some((id) => merged.has(id) || kept.has(id) || id === out.entity_id))
		fail('An entry cannot be merged and hidden in the same go');
	if (!out.merges.length && !out.file.length && !out.rename.length && !out.hide.length)
		fail('Nothing to apply');
	return out;
}
