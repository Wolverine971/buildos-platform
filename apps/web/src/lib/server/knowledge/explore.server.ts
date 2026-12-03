// apps/web/src/lib/server/knowledge/explore.server.ts
//
// The explorer's one answer (tasker 174, follow-on 2): put one thing in the middle and return
// everything tied to it, already grouped and worded for the page. The middle can be a saved
// entry (person, organization, place, or another kind) or a project, task or document. The
// shapes are in `components/knowledge/explore-types.ts`.
//
// Who may see what:
//   - Saved entries, their links to each other and their links to tasks and documents are
//     filtered by owner in every query AND checked again on the rows that come back, so the
//     answer is the same for a signed-in client (row security) and a service client (none).
//   - Tasks, documents and projects are read with the given client. One that does not come
//     back (deleted, or not this person's to open) is dropped without a word, and so is work
//     inside a project that does not come back.
//
// Bounded: a hub stays fast because every read has a ceiling, reads that do not depend on each
// other run together, and nothing is read once per item. When a ceiling cuts something, one
// plain sentence goes into `notes`.
//
// No `$lib`, `$env` or SvelteKit imports here on purpose: `scripts/knowledge-explore-try.ts`
// imports this file from a plain script.

import {
	KNOWLEDGE_KIND_DEFINITIONS,
	KNOWLEDGE_ORG_TIE_PREDICATES,
	KNOWLEDGE_UUID_PATTERN,
	getKnowledgePredicate,
	isKnowledgeKind,
	readOrgPeople,
	readOrgTree,
	type KnowledgeDataClient
} from '@buildos/shared-agent-ops/knowledge';
import {
	EXPLORE_GROUP_LIMIT,
	type ExploreCenter,
	type ExploreGroup,
	type ExploreItem,
	type ExploreKind,
	type ExploreParam,
	type ExplorePayload
} from '../../components/knowledge/explore-types';

// --- Ceilings -----------------------------------------------------------------------------

/** Tasks and documents read for a saved entry in the middle: the newest ones. */
export const EXPLORE_MAX_CENTER_LINKS = 300;
/** One owner-wide read of "which entry is named where", used to order people and parts. */
export const EXPLORE_MAX_OWNER_LINKS = 5000;
/** Tasks, and documents, considered for a project in the middle. */
export const EXPLORE_MAX_PROJECT_RECORDS = 1000;
/** A task or document in the middle looks for similar work through this many of its names. */
export const EXPLORE_MAX_NEAR_ENTRIES = 30;
/** Similar tasks and documents checked (the closest ones). */
export const EXPLORE_MAX_NEAR_RECORDS = 200;
/** Their own entry: "Projects that name people" looks at this many of the newest name links. */
export const EXPLORE_MAX_RECENT_LINKS = 600;
/** Their own entry: this many of the most-named entries are checked for "Organizations in your work". */
export const EXPLORE_MAX_WORK_ENTRIES = 600;
/** An organization shows under "in the same work" only when it shares at least this many. */
export const EXPLORE_ORG_SHARED_MIN = 2;

const RECORD_CHUNK = 100;
const NAME_CHUNK = 150;
/** The database hands back at most this many rows per request. */
const PAGE = 1000;
const MAX_FACTS_OUT = 1000;
const MAX_FACTS_IN = 200;
/** Names read for one batch of tasks and documents, or for one batch of entries. */
const MAX_LINKS_PER_BATCH = 5000;
/** Places within places, and the fallback when the organization tree functions are missing. */
const MAX_WALK_DEPTH = 8;
const MAX_WALK_NODES = 500;

const UUID = KNOWLEDGE_UUID_PATTERN;
const SHOWN_FACT_STATUSES = ['active', 'suggested', 'disputed'];
const FILED_FACT_STATUSES = ['active'];
const WORK_KINDS = ['task', 'document'] as const;
const ORG_TIES: readonly string[] = KNOWLEDGE_ORG_TIE_PREDICATES;

type WorkKind = (typeof WORK_KINDS)[number];

export interface ExploreInput {
	/** The caller's own client, or a service client (the answer is the same). */
	db: KnowledgeDataClient;
	/** From the signed-in session, never from the request. */
	userId: string;
	target: { param: ExploreParam; id: string };
}

interface Ctx {
	db: KnowledgeDataClient;
	userId: string;
	/** Owner-or-public, as `readEntryNames` and `getEntity` spell it. */
	visible: string;
	notes: string[];
}

interface Entry {
	id: string;
	kind: ExploreKind;
	/** The saved kind as stored: "org", "website", "video"... */
	raw: string;
	name: string;
	/** The signed-in person's own entry. */
	self: boolean;
}

interface EntityRow {
	id: string;
	kind: string;
	name: string;
	is_self: boolean | null;
	status: string;
	scope: string;
	owner_user_id: string | null;
	merged_into_id?: string | null;
}

interface FactRow {
	entity_id: string;
	predicate: string;
	object_entity_id: string | null;
	qualifiers: Record<string, unknown> | null;
	valid_to: string | null;
	status: string;
	scope: string;
	owner_user_id: string | null;
}

interface LinkRow {
	id: string;
	entity_id: string;
	record_kind: string;
	record_id: string;
	owner_user_id: string;
}

interface WorkRecord {
	id: string;
	kind: WorkKind;
	title: string;
	project_id: string | null;
	done: boolean;
}

interface Work {
	/** Only what came back and is not deleted, inside a project that also came back. */
	records: Map<string, WorkRecord>;
	projects: Map<string, string>;
}

/** One step of a filing tree, without the root. */
interface TreeNode {
	id: string;
	/** The neighbor one step closer to the root. */
	parent_id: string;
	depth: number;
}

/** A person (or, for a place, an organization) tied to something in a tree. */
interface TieRow {
	subject_id: string;
	object_id: string;
	predicate: string;
	current: boolean;
	title: string | null;
}

/** A group before it is cut to size. */
interface Draft {
	key: string;
	side: 'left' | 'right';
	label: string;
	head?: { kind: 'project'; id: string; name: string };
	items: ExploreItem[];
	/** The real number when it is known to be more than what was read (a count from the database). */
	total?: number;
}

// --- Small helpers ------------------------------------------------------------------------

function fail(context: string, error: unknown): never {
	const message =
		error && typeof error === 'object' && 'message' in error
			? String((error as { message: unknown }).message)
			: String(error);
	throw new Error(`${context}: ${message}`);
}

function chunks<T>(items: readonly T[], size: number): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
	return out;
}

function uniq<T>(items: Iterable<T>): T[] {
	return [...new Set(items)];
}

function addTo<K, V>(map: Map<K, Set<V>>, key: K, value: V) {
	let set = map.get(key);
	if (!set) map.set(key, (set = new Set()));
	set.add(value);
}

function note(ctx: Ctx, sentence: string) {
	if (!ctx.notes.includes(sentence)) ctx.notes.push(sentence);
}

function isWorkKind(value: string): value is WorkKind {
	return (WORK_KINDS as readonly string[]).includes(value);
}

function kindOf(raw: string): ExploreKind {
	return raw === 'person' || raw === 'org' || raw === 'place' ? raw : 'other';
}

function kindLabel(raw: string): string {
	return isKnowledgeKind(raw) ? KNOWLEDGE_KIND_DEFINITIONS[raw].label : 'Saved entry';
}

/** Strongest first, then by name. */
function strongest(a: ExploreItem, b: ExploreItem): number {
	return (b.count ?? 0) - (a.count ?? 0) || a.name.localeCompare(b.name);
}

function firstOfEach(items: ExploreItem[]): ExploreItem[] {
	const seen = new Set<string>();
	return items.filter((item) => (seen.has(item.id) ? false : (seen.add(item.id), true)));
}

// --- Words on screen ----------------------------------------------------------------------

/**
 * The relation word for a link between two saved entries. The vocabulary's own label, except
 * the two the explorer says differently: a past job ("Worked at") and where someone is
 * ("Based in").
 */
function relation(predicate: string, current = true): string {
	if (predicate === 'works_at' && !current) return 'Worked at';
	if (predicate === 'located_in') return 'Based in';
	return getKnowledgePredicate(predicate)?.label ?? predicate.split('_').join(' ');
}

const tasksAndDocuments = (n: number) =>
	n === 1 ? '1 task or document' : `${n} tasks and documents`;
const namedOverall = (n: number) => `Named in ${tasksAndDocuments(n)}`;
const namedTogether = (n: number) => `Named in ${n} of the same tasks and documents`;
const namedHere = (n: number) => `Named in ${tasksAndDocuments(n)} here`;
const sharesNames = (n: number) => `Shares ${n} ${n === 1 ? 'name' : 'names'} with this one`;
const namesEntries = (n: number) => `Names ${n} saved ${n === 1 ? 'entry' : 'entries'}`;
const namingHere = (n: number) =>
	n === 1
		? '1 task or document here names someone'
		: `${n} tasks and documents here name someone`;

function entryItem(entry: Entry, extra: Partial<ExploreItem> = {}): ExploreItem {
	return { kind: entry.kind, id: entry.id, name: entry.name, ...extra };
}

/** `count` and its sentence, left off when there is nothing to count. */
function counted(n: number, say: (n: number) => string): Partial<ExploreItem> {
	return n > 0 ? { count: n, count_label: say(n) } : {};
}

function recordItem(record: WorkRecord, extra: Partial<ExploreItem> = {}): ExploreItem {
	return {
		kind: record.kind,
		id: record.id,
		name: record.title,
		...(record.done ? { done: true } : {}),
		...extra
	};
}

// --- Reads --------------------------------------------------------------------------------

const ENTITY_COLUMNS = 'id, kind, name, is_self, status, scope, owner_user_id';
const FACT_COLUMNS =
	'entity_id, predicate, object_entity_id, qualifiers, valid_to, status, scope, owner_user_id';
const LINK_COLUMNS = 'id, entity_id, record_kind, record_id, owner_user_id';

function toEntry(ctx: Ctx, row: EntityRow): Entry {
	return {
		id: row.id,
		kind: kindOf(row.kind),
		raw: row.kind,
		name: row.name?.trim() || 'Unnamed',
		self: row.is_self === true && row.owner_user_id === ctx.userId
	};
}

/**
 * Entries this person may see, by id: their own or public, active only (the rule
 * `readEntryNames` uses, plus the row check that makes a service client safe). Everything on
 * the left side of the answer passes through here, so nothing else can put an entry on screen.
 */
async function readEntries(ctx: Ctx, ids: Iterable<string>): Promise<Map<string, Entry>> {
	const wanted = uniq([...ids].filter((id) => UUID.test(id)));
	const pages = await Promise.all(
		chunks(wanted, NAME_CHUNK).map(async (group) => {
			const { data, error } = await ctx.db
				.from('knowledge_entities')
				.select(ENTITY_COLUMNS)
				.in('id', group)
				.eq('status', 'active')
				.or(ctx.visible);
			if (error) fail('Load names', error);
			return (data ?? []) as EntityRow[];
		})
	);
	const out = new Map<string, Entry>();
	for (const row of pages.flat()) {
		if (row.status !== 'active') continue;
		if (row.owner_user_id !== ctx.userId && row.scope !== 'public') continue;
		out.set(row.id, toEntry(ctx, row));
	}
	return out;
}

/** The entry in the middle. Follows a merge to the entry that was kept, as the card does. */
async function readCenterEntry(ctx: Ctx, id: string): Promise<Entry | null> {
	let at = id;
	for (let hop = 0; hop < 4; hop++) {
		const { data, error } = await ctx.db
			.from('knowledge_entities')
			.select(`${ENTITY_COLUMNS}, merged_into_id`)
			.eq('id', at)
			.or(ctx.visible)
			.maybeSingle();
		if (error) fail('Load entry', error);
		const row = data as EntityRow | null;
		if (!row) return null;
		const own = row.owner_user_id === ctx.userId;
		if (!own && row.scope !== 'public') return null;
		if (row.status === 'merged' && row.merged_into_id && UUID.test(row.merged_into_id)) {
			at = row.merged_into_id;
			continue;
		}
		// Someone else's public entry only while it is active; their own, whatever its state.
		if (row.status !== 'active' && !own) return null;
		if (row.status === 'merged') return null;
		return toEntry(ctx, row);
	}
	return null;
}

/** Links between saved entries the person may see. `where` narrows; the newest come first. */
async function readFacts(
	ctx: Ctx,
	where: (query: any) => any,
	options: { statuses?: string[]; limit: number }
): Promise<FactRow[]> {
	const statuses = options.statuses ?? SHOWN_FACT_STATUSES;
	const { data, error } = await where(
		ctx.db
			.from('knowledge_facts')
			.select(FACT_COLUMNS)
			.or(ctx.visible)
			.in('status', statuses)
			.not('object_entity_id', 'is', null)
	)
		.order('observed_at', { ascending: false })
		.limit(options.limit);
	if (error) fail('Load links between entries', error);
	return ((data ?? []) as FactRow[]).filter(
		(row) =>
			Boolean(row.object_entity_id) &&
			statuses.includes(row.status) &&
			(row.owner_user_id === ctx.userId || row.scope === 'public')
	);
}

/** The same, for many entries on one side of the link, in batches that run together. */
async function readFactsFor(
	ctx: Ctx,
	side: 'entity_id' | 'object_entity_id',
	ids: readonly string[],
	predicates: readonly string[],
	statuses: string[]
): Promise<FactRow[]> {
	const pages = await Promise.all(
		chunks(uniq(ids), NAME_CHUNK).map((group) =>
			readFacts(ctx, (query) => query.in(side, group).in('predicate', [...predicates]), {
				statuses,
				limit: PAGE
			})
		)
	);
	return pages.flat();
}

/**
 * Which entry is named in which task or document: this person's own rows only, the newest
 * first, at most `cap`. `cut` says there were more.
 */
async function readLinks(
	ctx: Ctx,
	where: (query: any) => any,
	cap: number
): Promise<{ rows: LinkRow[]; cut: boolean }> {
	const rows: LinkRow[] = [];
	// One row past the ceiling tells "exactly that many" from "more than that".
	const want = cap + 1;
	for (let from = 0; from < want; from += PAGE) {
		const to = Math.min(from + PAGE, want) - 1;
		const { data, error } = await where(
			ctx.db
				.from('knowledge_record_links')
				.select(LINK_COLUMNS)
				.eq('owner_user_id', ctx.userId)
				.in('record_kind', [...WORK_KINDS])
		)
			.order('created_at', { ascending: false })
			.order('id', { ascending: true })
			.range(from, to);
		if (error) fail('Load where names appear', error);
		const page = (data ?? []) as LinkRow[];
		rows.push(...page);
		if (page.length < to - from + 1) break;
	}
	const mine = rows.filter(
		(row) => row.owner_user_id === ctx.userId && isWorkKind(row.record_kind)
	);
	return { rows: mine.slice(0, cap), cut: rows.length > cap };
}

/** Every name in these tasks and documents (the person's own links), by record. */
async function readLinksOfRecords(ctx: Ctx, recordIds: readonly string[]): Promise<LinkRow[]> {
	const pages = await Promise.all(
		chunks(uniq(recordIds), RECORD_CHUNK).map((group) =>
			readLinks(ctx, (query) => query.in('record_id', group), MAX_LINKS_PER_BATCH)
		)
	);
	if (pages.some((page) => page.cut))
		note(ctx, 'Some tasks and documents name too many entries to count them all.');
	return pages.flatMap((page) => page.rows);
}

/** Titles of tasks and documents, with the caller's client, plus the projects they sit in. */
async function readWork(
	ctx: Ctx,
	refs: ReadonlyArray<{ kind: string; id: string }>
): Promise<Work> {
	const read = async (table: string, kind: WorkKind): Promise<WorkRecord[]> => {
		const ids = uniq(refs.filter((ref) => ref.kind === kind).map((ref) => ref.id));
		const pages = await Promise.all(
			chunks(ids, RECORD_CHUNK).map(async (group) => {
				const { data, error } = await ctx.db
					.from(table)
					.select('id, title, project_id, state_key, deleted_at')
					.in('id', group)
					.is('deleted_at', null);
				if (error) fail('Load tasks and documents', error);
				return (data ?? []) as Array<{
					id: string;
					title: string | null;
					project_id: string | null;
					state_key: string | null;
					deleted_at: string | null;
				}>;
			})
		);
		return pages
			.flat()
			.filter((row) => !row.deleted_at)
			.map((row) => ({
				id: row.id,
				kind,
				title: row.title?.trim() || 'Untitled',
				project_id: row.project_id ?? null,
				done: kind === 'task' && row.state_key === 'done'
			}));
	};
	const [tasks, documents] = await Promise.all([
		read('onto_tasks', 'task'),
		read('onto_documents', 'document')
	]);
	const rows = [...tasks, ...documents];
	const projects = await readProjects(
		ctx,
		rows.flatMap((row) => (row.project_id ? [row.project_id] : []))
	);
	const records = new Map<string, WorkRecord>();
	for (const row of rows) {
		// Work inside a project that is deleted or not theirs to open is not shown either.
		if (row.project_id && !projects.has(row.project_id)) continue;
		records.set(row.id, row);
	}
	return { records, projects };
}

async function readProjects(ctx: Ctx, ids: readonly string[]): Promise<Map<string, string>> {
	const pages = await Promise.all(
		chunks(uniq(ids), RECORD_CHUNK).map(async (group) => {
			const { data, error } = await ctx.db
				.from('onto_projects')
				.select('id, name, deleted_at')
				.in('id', group)
				.is('deleted_at', null);
			if (error) fail('Load projects', error);
			return (data ?? []) as Array<{
				id: string;
				name: string | null;
				deleted_at: string | null;
			}>;
		})
	);
	const out = new Map<string, string>();
	for (const row of pages.flat())
		if (!row.deleted_at) out.set(row.id, row.name?.trim() || 'Untitled project');
	return out;
}

/**
 * How many people an entry knows, counted by the database without reading them (same filters
 * as the read). Null when the count cannot be had; the caller then says what it did read.
 */
async function countKnown(ctx: Ctx, entityId: string): Promise<number | null> {
	try {
		const { count, error } = await ctx.db
			.from('knowledge_facts')
			.select('id', { count: 'exact', head: true })
			.eq('entity_id', entityId)
			.eq('predicate', 'knows')
			.or(ctx.visible)
			.in('status', SHOWN_FACT_STATUSES)
			.not('object_entity_id', 'is', null);
		return error || typeof count !== 'number' ? null : count;
	} catch {
		return null;
	}
}

/** A job or membership read the way the organization tree reads it: still current, and its title. */
function tieOf(fact: FactRow): TieRow {
	const q = fact.qualifiers ?? {};
	const title = [q.title, q.role].find(
		(value): value is string => typeof value === 'string' && value.trim() !== ''
	);
	return {
		subject_id: fact.entity_id,
		object_id: fact.object_entity_id as string,
		predicate: fact.predicate,
		current: !fact.valid_to && q.current !== false && q.current !== 'false' && !('end' in q),
		title: title?.trim() ?? null
	};
}

/**
 * What a place sits inside or holds (places are filed under places), and the stand-in for the
 * organization tree when its database functions are missing. One read per level, never one per
 * entry. Kinds are checked afterwards by `keepTree`, once names are known.
 */
async function walkFiling(ctx: Ctx, rootId: string, up: boolean): Promise<TreeNode[]> {
	const seen = new Set([rootId]);
	const out: TreeNode[] = [];
	let frontier = [rootId];
	for (let depth = 1; depth <= MAX_WALK_DEPTH && frontier.length; depth++) {
		const facts = await readFactsFor(
			ctx,
			up ? 'entity_id' : 'object_entity_id',
			frontier,
			['part_of'],
			FILED_FACT_STATUSES
		);
		const next: string[] = [];
		for (const fact of facts) {
			const from = up ? fact.entity_id : (fact.object_entity_id as string);
			const to = up ? (fact.object_entity_id as string) : fact.entity_id;
			if (seen.has(to) || out.length >= MAX_WALK_NODES) continue;
			seen.add(to);
			out.push({ id: to, parent_id: from, depth });
			next.push(to);
		}
		frontier = next;
	}
	return out;
}

/** The tree under (or above) an organization or place, without the entry itself. */
async function readTree(ctx: Ctx, center: Entry, up: boolean): Promise<TreeNode[]> {
	if (center.raw === 'org') {
		const found = await readOrgTree(ctx.db, ctx.userId, [center.id], up);
		if (found)
			return found
				.filter((node) => node.org_id !== center.id && node.depth > 0)
				.map((node) => ({
					id: node.org_id,
					parent_id: node.parent_id ?? center.id,
					depth: node.depth
				}));
	}
	return walkFiling(ctx, center.id, up);
}

/** Only entries of the middle's own kind that the person may see, reached through such entries. */
function keepTree(nodes: TreeNode[], center: Entry, entries: Map<string, Entry>): TreeNode[] {
	const kept = new Set([center.id]);
	const out: TreeNode[] = [];
	for (const node of [...nodes].sort((a, b) => a.depth - b.depth)) {
		if (entries.get(node.id)?.raw !== center.raw || !kept.has(node.parent_id)) continue;
		kept.add(node.id);
		out.push(node);
	}
	return out;
}

/** Everyone tied to an organization or to anything under it; for a place, who is based there. */
async function readTreeTies(ctx: Ctx, center: Entry, underIds: string[]): Promise<TieRow[]> {
	if (center.raw === 'org') {
		const people = await readOrgPeople(ctx.db, ctx.userId, underIds);
		if (people)
			return people.map((link) => ({
				subject_id: link.person_id,
				object_id: link.org_id,
				predicate: link.predicate,
				current: link.is_current,
				title: link.title
			}));
		return (
			await readFactsFor(ctx, 'object_entity_id', underIds, ORG_TIES, SHOWN_FACT_STATUSES)
		).map(tieOf);
	}
	return (
		await readFactsFor(ctx, 'object_entity_id', underIds, ['located_in'], SHOWN_FACT_STATUSES)
	).map(tieOf);
}

// --- Putting the answer together ----------------------------------------------------------

/** One group per project, biggest first, tasks before documents; work with no project last. */
function workDrafts(work: Work, newestFirst: readonly string[]): Draft[] {
	const byProject = new Map<string, WorkRecord[]>();
	for (const id of uniq(newestFirst)) {
		const record = work.records.get(id);
		if (!record) continue;
		const key = record.project_id ?? '';
		byProject.set(key, [...(byProject.get(key) ?? []), record]);
	}
	const tasksFirst = (list: WorkRecord[]) =>
		[
			...list.filter((r) => r.kind === 'task'),
			...list.filter((r) => r.kind === 'document')
		].map((record) => recordItem(record));
	const drafts: Draft[] = [...byProject]
		.filter(([projectId]) => projectId !== '')
		.map(([projectId, list]) => ({
			projectId,
			name: work.projects.get(projectId) ?? 'Untitled project',
			list
		}))
		.sort((a, b) => b.list.length - a.list.length || a.name.localeCompare(b.name))
		.map(({ projectId, name, list }) => ({
			key: `project:${projectId}`,
			side: 'right' as const,
			label: name,
			head: { kind: 'project' as const, id: projectId, name },
			items: tasksFirst(list)
		}));
	const loose = byProject.get('');
	if (loose?.length)
		drafts.push({
			key: 'project:none',
			side: 'right',
			label: 'No project',
			items: tasksFirst(loose)
		});
	return drafts;
}

/** Cut each group to size, drop the empty ones, and count distinct things by kind. */
function finish(center: ExploreCenter, drafts: Draft[], notes: string[]): ExplorePayload {
	const seen = new Map<ExploreKind, Set<string>>();
	const unread = new Map<ExploreKind, number>();
	const groups: ExploreGroup[] = [];
	for (const draft of drafts) {
		const items = firstOfEach(draft.items).filter(
			(item) => !(item.id === center.id && item.kind === center.kind)
		);
		const first = items[0];
		if (!first) continue;
		for (const item of items) addTo(seen, item.kind, item.id);
		if (draft.head) addTo(seen, draft.head.kind, draft.head.id);
		const total = Math.max(items.length, draft.total ?? 0);
		// The ones counted but not read are more of the same kind, and not yet seen elsewhere.
		if (total > items.length)
			unread.set(first.kind, (unread.get(first.kind) ?? 0) + total - items.length);
		groups.push({
			key: draft.key,
			side: draft.side,
			label: draft.label,
			...(draft.head ? { head: draft.head } : {}),
			items: items.slice(0, EXPLORE_GROUP_LIMIT),
			total
		});
	}
	const totals: Partial<Record<ExploreKind, number>> = {};
	for (const [kind, ids] of seen) totals[kind] = ids.size + (unread.get(kind) ?? 0);
	return { center, groups, totals, notes };
}

/** How many tasks and documents name each entry, from rows of "entry named in record". */
function weigh(rows: readonly LinkRow[]): Map<string, Set<string>> {
	const out = new Map<string, Set<string>>();
	for (const row of rows) addTo(out, row.entity_id, row.record_id);
	return out;
}

// --- A saved entry in the middle ----------------------------------------------------------

async function exploreEntry(ctx: Ctx, id: string): Promise<ExplorePayload | null> {
	const center = await readCenterEntry(ctx, id);
	if (!center) return null;
	const isPerson = center.kind === 'person';
	const isTree = center.kind === 'org' || center.kind === 'place';

	// Wave 1: everything that hangs off the middle itself.
	const [out, knows, incoming, own, ownerWide, downRaw, upRaw] = await Promise.all([
		isTree
			? []
			: readFacts(ctx, (q) => q.eq('entity_id', center.id).neq('predicate', 'knows'), {
					limit: MAX_FACTS_OUT
				}),
		// Read apart from the rest: a long "people you know" list must not crowd out a job.
		isPerson
			? readFacts(ctx, (q) => q.eq('entity_id', center.id).eq('predicate', 'knows'), {
					limit: MAX_FACTS_OUT
				})
			: [],
		isTree
			? []
			: readFacts(ctx, (q) => q.eq('object_entity_id', center.id), {
					limit: MAX_FACTS_IN + 1
				}),
		readLinks(ctx, (q) => q.eq('entity_id', center.id), EXPLORE_MAX_CENTER_LINKS),
		isTree || center.self ? readLinks(ctx, (q) => q, EXPLORE_MAX_OWNER_LINKS) : null,
		isTree ? readTree(ctx, center, false) : [],
		isTree ? readTree(ctx, center, true) : []
	]);
	if (own.cut)
		note(
			ctx,
			`Only the newest ${EXPLORE_MAX_CENTER_LINKS} tasks and documents that name this were read.`
		);
	if (ownerWide?.cut)
		note(
			ctx,
			`Counts next to names come from the newest ${EXPLORE_MAX_OWNER_LINKS.toLocaleString('en-US')} times a name appears in your tasks and documents.`
		);
	if (out.length >= MAX_FACTS_OUT)
		note(
			ctx,
			`Only the newest ${MAX_FACTS_OUT.toLocaleString('en-US')} links from this entry were read.`
		);
	const knowsCut = knows.length >= MAX_FACTS_OUT;
	if (knowsCut && !center.self)
		note(
			ctx,
			`Only the newest ${MAX_FACTS_OUT.toLocaleString('en-US')} people they know were read.`
		);
	if (incoming.length > MAX_FACTS_IN)
		note(ctx, `Only the newest ${MAX_FACTS_IN} links pointing at this entry were read.`);
	const incomingShown = incoming.slice(0, MAX_FACTS_IN);

	// Wave 2: what those reads point at.
	const ownRefs = own.rows.map((row) => ({ kind: row.record_kind, id: row.record_id }));
	const ownRecordIds = uniq(ownRefs.map((ref) => ref.id));
	const tieFacts = out.filter((fact) => ORG_TIES.includes(fact.predicate));
	const underRawIds = [center.id, ...downRaw.map((node) => node.id)];
	const weights = weigh(ownerWide?.rows ?? []);
	const weight = (entityId: string) => weights.get(entityId)?.size ?? 0;
	// Their own entry is the page's starting point, and the owner is rarely named in their own
	// work: it also shows where names turn up most, from the owner-wide read already made.
	const recent = center.self ? (ownerWide?.rows ?? []).slice(0, EXPLORE_MAX_RECENT_LINKS) : [];
	const recentCut = center.self && (ownerWide?.rows.length ?? 0) > EXPLORE_MAX_RECENT_LINKS;
	const mostNamed = center.self
		? [...weights]
				.filter(([, records]) => records.size >= EXPLORE_ORG_SHARED_MIN)
				.sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0]))
				.map(([entityId]) => entityId)
		: [];
	const workEntries = mostNamed.slice(0, EXPLORE_MAX_WORK_ENTRIES);
	const [shared, work, parents, treeTies, knownCount] = await Promise.all([
		readLinksOfRecords(ctx, ownRecordIds),
		// One read of titles for both: the middle's own work and the newest named work.
		readWork(ctx, [
			...ownRefs,
			...recent.map((row) => ({ kind: row.record_kind, id: row.record_id }))
		]),
		isPerson
			? readFactsFor(
					ctx,
					'entity_id',
					tieFacts.map((fact) => fact.object_entity_id as string),
					['part_of'],
					FILED_FACT_STATUSES
				)
			: [],
		isTree ? readTreeTies(ctx, center, underRawIds) : [],
		// The list was cut: ask how many there really are.
		center.self && knowsCut ? countKnown(ctx, center.id) : null
	]);
	if (center.self && knowsCut && knownCount === null)
		note(
			ctx,
			`Only the newest ${MAX_FACTS_OUT.toLocaleString('en-US')} people you know were read.`
		);

	// Wave 3: names, for every entry any of it mentions.
	const entries = await readEntries(ctx, [
		...out.map((fact) => fact.object_entity_id as string),
		...knows.map((fact) => fact.object_entity_id as string),
		...incomingShown.map((fact) => fact.entity_id),
		...shared.map((row) => row.entity_id),
		...parents.map((fact) => fact.object_entity_id as string),
		...downRaw.map((node) => node.id),
		...upRaw.map((node) => node.id),
		...treeTies.map((tie) => tie.subject_id),
		...workEntries
	]);

	// Named in the same tasks and documents (only ones that can be opened).
	const together = new Map<string, Set<string>>();
	for (const row of shared)
		if (row.entity_id !== center.id && work.records.has(row.record_id))
			addTo(together, row.entity_id, row.record_id);
	const namedWith = (kind: ExploreKind, skip: Set<string>, min = 1): ExploreItem[] =>
		[...together]
			.flatMap(([entityId, records]) => {
				const entry = entries.get(entityId);
				if (!entry || entry.kind !== kind || skip.has(entityId) || records.size < min)
					return [];
				return [entryItem(entry, counted(records.size, namedTogether))];
			})
			.sort(strongest);

	const drafts: Draft[] = [];
	const left = (key: string, label: string, items: ExploreItem[], total?: number) =>
		drafts.push({ key, side: 'left', label, items, ...(total ? { total } : {}) });

	if (isTree) {
		const down = keepTree(downRaw, center, entries);
		const up = keepTree(upRaw, center, entries);
		const depthOf = new Map<string, number>([[center.id, 0]]);
		for (const node of down) depthOf.set(node.id, node.depth);

		left(
			'up',
			'Sits inside',
			up.map((node) =>
				entryItem(entries.get(node.id) as Entry, {
					note: node.depth === 1 ? 'directly' : 'further up'
				})
			)
		);
		left(
			'down',
			'Parts of it',
			down
				.filter((node) => node.depth === 1)
				.map((node) =>
					entryItem(entries.get(node.id) as Entry, counted(weight(node.id), namedOverall))
				)
				.sort(strongest)
		);

		// One line per person: the tie closest to the middle, a current one before a past one.
		const rank = (tie: TieRow) =>
			(depthOf.get(tie.object_id) ?? 99) * 2 + (tie.current ? 0 : 1);
		const best = new Map<string, TieRow>();
		const basedHere: ExploreItem[] = [];
		for (const tie of treeTies) {
			const subject = entries.get(tie.subject_id);
			if (!subject || !depthOf.has(tie.object_id)) continue;
			if (subject.kind === 'org' && center.kind === 'place') {
				if (tie.object_id === center.id) basedHere.push(entryItem(subject));
				continue;
			}
			if (subject.kind !== 'person') continue;
			const held = best.get(subject.id);
			if (!held || rank(tie) < rank(held)) best.set(subject.id, tie);
		}
		const people = [...best.values()]
			.map((tie) => {
				const inner = tie.object_id === center.id ? null : entries.get(tie.object_id);
				return {
					tie,
					item: entryItem(entries.get(tie.subject_id) as Entry, {
						note:
							relation(tie.predicate, tie.current) +
							(inner ? ` ${inner.name}` : '') +
							(tie.title ? ` · ${tie.title}` : '')
					})
				};
			})
			.sort(
				(a, b) =>
					weight(b.item.id) - weight(a.item.id) ||
					rank(a.tie) - rank(b.tie) ||
					a.item.name.localeCompare(b.item.name)
			)
			.map((row) => row.item);
		left('people', center.kind === 'place' ? 'People based here' : 'People', people);
		if (center.kind === 'place')
			left(
				'based',
				'Organizations based here',
				basedHere.sort((a, b) => a.name.localeCompare(b.name))
			);
		left('with', 'People named with it', namedWith('person', new Set(best.keys())));
	} else {
		const tieItem = (fact: FactRow): Array<{ current: boolean; item: ExploreItem }> => {
			const org = entries.get(fact.object_entity_id as string);
			if (!org) return [];
			const tie = tieOf(fact);
			const above = parents
				.filter((parent) => parent.entity_id === org.id)
				.flatMap((parent) => {
					const entry = entries.get(parent.object_entity_id as string);
					return entry && entry.raw === org.raw ? [entry.name] : [];
				})
				.sort((a, b) => a.localeCompare(b))[0];
			return [
				{
					current: tie.current,
					item: entryItem(org, {
						note:
							relation(fact.predicate, tie.current) +
							(tie.title ? ` · ${tie.title}` : '') +
							(above ? ` · inside ${above}` : '')
					})
				}
			];
		};
		// Where they are now before where they were, then by name; one line per organization.
		const orgs = isPerson
			? firstOfEach(
					tieFacts
						.flatMap(tieItem)
						.sort(
							(a, b) =>
								Number(b.current) - Number(a.current) ||
								a.item.name.localeCompare(b.item.name)
						)
						.map((row) => row.item)
				)
			: [];
		const listed = new Set(orgs.map((item) => item.id));

		const rest: ExploreItem[] = [
			...out
				.filter(
					(fact) =>
						!(isPerson && ORG_TIES.includes(fact.predicate)) &&
						!(isPerson && fact.predicate === 'located_in')
				)
				.map((fact) => ({ fact, incoming: false })),
			// "People you know" is its own group on the person's own entry.
			...(center.self ? [] : knows.map((fact) => ({ fact, incoming: false }))),
			...incomingShown
				.filter(
					(fact) => !(fact.predicate === 'knows' && entries.get(fact.entity_id)?.self)
				)
				.map((fact) => ({ fact, incoming: true }))
		].flatMap(({ fact, incoming: fromThem }) => {
			const other = entries.get(
				fromThem ? fact.entity_id : (fact.object_entity_id as string)
			);
			if (!other) return [];
			const word = relation(fact.predicate, tieOf(fact).current);
			return [entryItem(other, { note: fromThem ? `${word} (from them)` : word })];
		});

		if (isPerson) {
			left('orgs', 'Organizations', orgs);
			if (center.self) {
				const known = knows
					.flatMap((fact) => {
						const person = entries.get(fact.object_entity_id as string);
						return person
							? [entryItem(person, counted(weight(person.id), namedOverall))]
							: [];
					})
					.sort(strongest);
				// An imported address book is mostly people who never come up in the work. Lead
				// with the ones who do; the rest are one search away, and the total still counts
				// everyone.
				const inWork = known.filter((item) => item.count);
				left(
					'know',
					'People you know',
					inWork.length ? inWork : known,
					knownCount ?? known.length
				);
				const inYourWork = workEntries
					.flatMap((entityId) => {
						const org = entries.get(entityId);
						return org && org.kind === 'org' && !listed.has(entityId)
							? [entryItem(org, counted(weight(entityId), namedOverall))]
							: [];
					})
					.sort(strongest);
				if (inYourWork.length && mostNamed.length > workEntries.length)
					note(
						ctx,
						`Only the ${EXPLORE_MAX_WORK_ENTRIES} most-named entries were checked for organizations in your work.`
					);
				left('orgwork', 'Organizations in your work', inYourWork);
				// "Organizations in your work" already covers the organizations named with them.
				left('with', 'People named with you', namedWith('person', new Set()));
			} else {
				left('with', 'People named with them', namedWith('person', new Set()));
				left(
					'orgwith',
					'Organizations in the same work',
					namedWith('org', listed, EXPLORE_ORG_SHARED_MIN)
				);
			}
			left(
				'places',
				'Places',
				out
					.filter((fact) => fact.predicate === 'located_in')
					.flatMap((fact) => {
						const place = entries.get(fact.object_entity_id as string);
						return place ? [entryItem(place, { note: relation('located_in') })] : [];
					})
					.sort((a, b) => a.name.localeCompare(b.name))
			);
			left('rest', 'Other links', rest);
		} else {
			left('rest', 'Other links', rest);
			left('with', 'People named with it', namedWith('person', new Set()));
			left(
				'orgwith',
				'Organizations in the same work',
				namedWith('org', new Set(), EXPLORE_ORG_SHARED_MIN)
			);
		}
	}

	drafts.push(
		...workDrafts(
			work,
			own.rows.map((row) => row.record_id)
		)
	);

	if (center.self) {
		// Which projects hold the work that names people, by how much of it does.
		const naming = new Map<string, Set<string>>();
		for (const row of recent) {
			const record = work.records.get(row.record_id);
			if (record?.project_id) addTo(naming, record.project_id, record.id);
		}
		const projects: ExploreItem[] = [...naming]
			.map(([projectId, records]) => ({
				kind: 'project' as const,
				id: projectId,
				name: work.projects.get(projectId) ?? 'Untitled project',
				...counted(records.size, namingHere)
			}))
			.sort(strongest);
		if (projects.length && recentCut)
			note(
				ctx,
				`Projects are ranked from the ${EXPLORE_MAX_RECENT_LINKS} most recent names in your tasks and documents.`
			);
		drafts.push({
			key: 'projects',
			side: 'right',
			label: 'Projects that name people',
			items: projects
		});
	}

	return finish(
		{
			kind: center.kind,
			id: center.id,
			name: center.name,
			kind_label: kindLabel(center.raw),
			...(center.self ? { is_self: true } : {}),
			href: `/knowledge?e=${center.id}`,
			open_label: 'Open card'
		},
		drafts,
		ctx.notes
	);
}

// --- A project in the middle --------------------------------------------------------------

async function exploreProject(ctx: Ctx, id: string): Promise<ExplorePayload | null> {
	const inProject = (table: string) =>
		ctx.db
			.from(table)
			.select('id, title, state_key, deleted_at')
			.eq('project_id', id)
			.is('deleted_at', null)
			.order('created_at', { ascending: false })
			.limit(EXPLORE_MAX_PROJECT_RECORDS);
	const [project, tasks, documents] = await Promise.all([
		ctx.db
			.from('onto_projects')
			.select('id, name, deleted_at')
			.eq('id', id)
			.is('deleted_at', null)
			.maybeSingle(),
		inProject('onto_tasks'),
		inProject('onto_documents')
	]);
	if (project.error) fail('Load project', project.error);
	if (tasks.error) fail('Load tasks', tasks.error);
	if (documents.error) fail('Load documents', documents.error);
	const found = project.data as {
		id: string;
		name: string | null;
		deleted_at: string | null;
	} | null;
	if (!found || found.deleted_at) return null;

	type Row = {
		id: string;
		title: string | null;
		state_key: string | null;
		deleted_at: string | null;
	};
	const records = new Map<string, WorkRecord>();
	const take = (rows: Row[], kind: WorkKind, plural: string) => {
		if (rows.length >= EXPLORE_MAX_PROJECT_RECORDS)
			note(
				ctx,
				`Only the newest ${EXPLORE_MAX_PROJECT_RECORDS.toLocaleString('en-US')} ${plural} in this project were read.`
			);
		for (const row of rows.slice(0, EXPLORE_MAX_PROJECT_RECORDS)) {
			if (row.deleted_at) continue;
			records.set(row.id, {
				id: row.id,
				kind,
				title: row.title?.trim() || 'Untitled',
				project_id: id,
				done: kind === 'task' && row.state_key === 'done'
			});
		}
	};
	take((tasks.data ?? []) as Row[], 'task', 'tasks');
	take((documents.data ?? []) as Row[], 'document', 'documents');

	const links = (await readLinksOfRecords(ctx, [...records.keys()])).filter((row) =>
		records.has(row.record_id)
	);
	const entries = await readEntries(
		ctx,
		links.map((row) => row.entity_id)
	);

	const recordsOf = new Map<string, Set<string>>();
	const namesIn = new Map<string, Set<string>>();
	for (const row of links) {
		if (!entries.has(row.entity_id)) continue;
		addTo(recordsOf, row.entity_id, row.record_id);
		addTo(namesIn, row.record_id, row.entity_id);
	}
	const named = (kind: ExploreKind): ExploreItem[] =>
		[...recordsOf]
			.flatMap(([entityId, set]) => {
				const entry = entries.get(entityId) as Entry;
				return entry.kind === kind ? [entryItem(entry, counted(set.size, namedHere))] : [];
			})
			.sort(strongest);
	const naming = (kind: WorkKind): ExploreItem[] =>
		[...namesIn]
			.flatMap(([recordId, set]) => {
				const record = records.get(recordId) as WorkRecord;
				return record.kind === kind
					? [recordItem(record, counted(set.size, namesEntries))]
					: [];
			})
			.sort(strongest);

	return finish(
		{
			kind: 'project',
			id,
			name: found.name?.trim() || 'Untitled project',
			kind_label: 'Project',
			href: `/projects/${id}`,
			open_label: 'Open project'
		},
		[
			{ key: 'people', side: 'left', label: 'People named in it', items: named('person') },
			{ key: 'orgs', side: 'left', label: 'Organizations named in it', items: named('org') },
			{ key: 'places', side: 'left', label: 'Places', items: named('place') },
			{
				key: 'tasks',
				side: 'right',
				label: 'Tasks that name someone',
				items: naming('task')
			},
			{
				key: 'documents',
				side: 'right',
				label: 'Documents that name someone',
				items: naming('document')
			}
		],
		ctx.notes
	);
}

// --- A task or document in the middle -----------------------------------------------------

async function exploreRecord(ctx: Ctx, kind: WorkKind, id: string): Promise<ExplorePayload | null> {
	const [work, here] = await Promise.all([
		readWork(ctx, [{ kind, id }]),
		readLinks(ctx, (q) => q.eq('record_kind', kind).eq('record_id', id), PAGE)
	]);
	const record = work.records.get(id);
	if (!record) return null;
	const projectName = record.project_id ? work.projects.get(record.project_id) : undefined;

	const namedIds = uniq(here.rows.map((row) => row.entity_id));
	// Everywhere else these entries are named: the counts, and the way to similar work.
	const [entries, elsewhere] = await Promise.all([
		readEntries(ctx, namedIds),
		Promise.all(
			chunks(namedIds, NAME_CHUNK).map((group) =>
				readLinks(ctx, (q) => q.in('entity_id', group), MAX_LINKS_PER_BATCH)
			)
		)
	]);
	if (elsewhere.some((page) => page.cut))
		note(
			ctx,
			`Counts next to names come from the newest ${MAX_LINKS_PER_BATCH.toLocaleString('en-US')} times these names appear in your tasks and documents.`
		);
	const all = elsewhere.flatMap((page) => page.rows).filter((row) => entries.has(row.entity_id));
	const weights = weigh(all);
	const weight = (entityId: string) => weights.get(entityId)?.size ?? 0;

	const named = (entryKind: ExploreKind): ExploreItem[] =>
		namedIds
			.flatMap((entityId) => {
				const entry = entries.get(entityId);
				return entry && entry.kind === entryKind
					? [entryItem(entry, counted(weight(entityId), namedOverall))]
					: [];
			})
			.sort(strongest);

	// Similar work: other tasks and documents that share the most names with this one.
	const shown = namedIds.filter((entityId) => entries.has(entityId));
	const through = new Set(
		[...shown].sort((a, b) => weight(b) - weight(a)).slice(0, EXPLORE_MAX_NEAR_ENTRIES)
	);
	if (shown.length > EXPLORE_MAX_NEAR_ENTRIES)
		note(
			ctx,
			`Similar work was found through the ${EXPLORE_MAX_NEAR_ENTRIES} most-named entries here.`
		);
	const overlap = new Map<string, { kind: string; names: Set<string> }>();
	for (const row of all) {
		if (row.record_id === id || !through.has(row.entity_id)) continue;
		let held = overlap.get(row.record_id);
		if (!held) overlap.set(row.record_id, (held = { kind: row.record_kind, names: new Set() }));
		held.names.add(row.entity_id);
	}
	const closest = [...overlap]
		.map(([recordId, held]) => ({ id: recordId, kind: held.kind, shared: held.names.size }))
		.sort((a, b) => b.shared - a.shared || a.id.localeCompare(b.id));
	if (closest.length > EXPLORE_MAX_NEAR_RECORDS)
		note(ctx, `Only the ${EXPLORE_MAX_NEAR_RECORDS} closest tasks and documents were checked.`);
	const candidates = closest.slice(0, EXPLORE_MAX_NEAR_RECORDS);
	const near = await readWork(ctx, candidates);

	return finish(
		{
			kind,
			id,
			name: record.title,
			kind_label: kind === 'task' ? 'Task' : 'Document',
			...(record.done ? { done: true } : {}),
			href: record.project_id
				? `/projects/${record.project_id}/${kind === 'task' ? 'tasks' : 'documents'}/${id}`
				: null,
			open_label: kind === 'task' ? 'Open task' : 'Open document'
		},
		[
			{ key: 'people', side: 'left', label: 'People named here', items: named('person') },
			{ key: 'orgs', side: 'left', label: 'Organizations named here', items: named('org') },
			{ key: 'places', side: 'left', label: 'Places', items: named('place') },
			{
				key: 'project',
				side: 'right',
				label: 'Project',
				items:
					record.project_id && projectName
						? [{ kind: 'project', id: record.project_id, name: projectName }]
						: []
			},
			{
				key: 'near',
				side: 'right',
				label: 'Work naming the same people',
				items: candidates
					.flatMap((candidate) => {
						const other = near.records.get(candidate.id);
						return other
							? [recordItem(other, counted(candidate.shared, sharesNames))]
							: [];
					})
					.sort(strongest)
			}
		],
		ctx.notes
	);
}

// --- The door -----------------------------------------------------------------------------

/**
 * Everything tied to one thing. Null when it does not exist or is not this person's to see.
 * Throws when a read fails.
 */
export async function loadExplore(input: ExploreInput): Promise<ExplorePayload | null> {
	const { db, userId, target } = input;
	// Both ids go into filters, so both must be plain ids.
	if (!UUID.test(userId) || !UUID.test(target.id)) return null;
	const ctx: Ctx = {
		db,
		userId,
		visible: `scope.eq.public,owner_user_id.eq.${userId}`,
		notes: []
	};
	switch (target.param) {
		case 'e':
			return exploreEntry(ctx, target.id);
		case 'project':
			return exploreProject(ctx, target.id);
		case 'task':
			return exploreRecord(ctx, 'task', target.id);
		case 'doc':
			return exploreRecord(ctx, 'document', target.id);
		default:
			return null;
	}
}

/** The signed-in person's own entry, which is the middle when the page opens with nothing chosen. */
export async function findOwnEntryId(
	db: KnowledgeDataClient,
	userId: string
): Promise<string | null> {
	if (!UUID.test(userId)) return null;
	const { data, error } = await db
		.from('knowledge_entities')
		.select('id, owner_user_id, is_self')
		.eq('owner_user_id', userId)
		.eq('is_self', true)
		.limit(1);
	if (error) fail('Load own entry', error);
	const row = (
		(data ?? []) as Array<{ id: string; owner_user_id: string | null; is_self: boolean }>
	).find((candidate) => candidate.owner_user_id === userId && candidate.is_self === true);
	return row?.id ?? null;
}
