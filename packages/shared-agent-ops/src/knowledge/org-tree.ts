// packages/shared-agent-ops/src/knowledge/org-tree.ts
//
// Organizations filed under organizations (tasker 174). One reader for "this organization and
// everything under it" and "the people tied to it", so the entry card, the people filters,
// chat and worker search always count the same people. The database functions live in
// supabase/migrations/20261203020100_knowledge_org_tree.sql.
//
// Every read here returns null when its function is not in the database yet (the code can ship
// before the migration), and callers fall back to what they did before nesting existed.
import { KNOWLEDGE_UUID_PATTERN } from './normalize';
import type { KnowledgeDataClient } from './types';

/** The ties that make a person "connected to" an organization. */
export const KNOWLEDGE_ORG_TIE_PREDICATES = ['works_at', 'member_of', 'educated_at'] as const;
export type KnowledgeOrgTieHow = (typeof KNOWLEDGE_ORG_TIE_PREDICATES)[number];

/** How many organizations or people one read will carry; far above any real tree today. */
const MAX_ORGS = 2000;
const MAX_PEOPLE = 5000;
const ID_CHUNK = 150;
const SUGGESTION_SCAN = 80;
const SUGGESTION_MAX = 25;

export interface KnowledgeOrgTreeNode {
	root_id: string;
	org_id: string;
	/** The neighbor one step closer to the root; null for the root itself. */
	parent_id: string | null;
	depth: number;
}

export interface KnowledgeOrgPersonLink {
	person_id: string;
	org_id: string;
	predicate: KnowledgeOrgTieHow;
	is_current: boolean;
	title: string | null;
}

export interface KnowledgeOrgTie {
	how: KnowledgeOrgTieHow;
	org_id: string;
	org: string;
	current: boolean;
	title?: string;
}

export interface KnowledgeOrgContextPerson {
	id: string;
	name: string;
	summary?: string;
	/** Tied straight to the card being looked at (not only to something under it). */
	direct: boolean;
	ties: KnowledgeOrgTie[];
}

export interface KnowledgeOrgContext {
	center: { id: string; kind: string; name: string };
	/** The tree functions are not in this database yet: nothing below is filled in. */
	unavailable?: true;
	/**
	 * Organization cards: each way up from this card, top first, without the card itself
	 * ("Marine Corps", "Recon" for BRC). Two parents give two paths.
	 */
	paths: Array<Array<{ id: string; name: string }>>;
	/** Every organization in the picture: the card, what it sits inside, what sits inside it. */
	orgs: Array<{ id: string; name: string; people: number }>;
	/** Filing links among those organizations: child is part of parent. */
	links: Array<{ child_id: string; parent_id: string }>;
	/** Organization cards: one page of everyone tied to it or to anything under it. */
	people: KnowledgeOrgContextPerson[];
	people_total: number;
	/** Person cards: the organizations this person is tied to. */
	ties: KnowledgeOrgTie[];
	/** Saved contacts whose name carries this card's name and who are not tied in yet. */
	suggestions: Array<{ id: string; name: string }>;
}

function missing(error: unknown): boolean {
	const code = (error as { code?: string } | null)?.code;
	// PGRST202 / 42883: the function isn't in this database yet (migration not applied).
	return code === 'PGRST202' || code === '42883';
}

function fail(context: string, error: unknown): never {
	const message =
		error && typeof error === 'object' && 'message' in error
			? String((error as { message: unknown }).message)
			: String(error);
	throw new Error(`${context}: ${message}`);
}

function uuids(values: readonly unknown[]): string[] {
	return [
		...new Set(
			values.filter(
				(value): value is string =>
					typeof value === 'string' && KNOWLEDGE_UUID_PATTERN.test(value)
			)
		)
	];
}

function chunks<T>(items: T[], size: number): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
	return out;
}

/** Rows from a table-returning function; null when it is missing or answered something else. */
async function rows<T>(
	db: KnowledgeDataClient,
	fn: string,
	args: Record<string, unknown>,
	context: string
): Promise<T[] | null> {
	const { data, error } = await db.rpc(fn, args);
	if (error) {
		if (missing(error)) return null;
		fail(context, error);
	}
	return Array.isArray(data) ? (data as T[]) : null;
}

/**
 * These organizations and everything under them (or, with `up`, everything they sit under).
 * One row per organization per root. `userId` must come from the authenticated session.
 */
export async function readOrgTree(
	db: KnowledgeDataClient,
	userId: string,
	roots: readonly string[],
	up = false
): Promise<KnowledgeOrgTreeNode[] | null> {
	const ids = uuids(roots).slice(0, MAX_ORGS);
	if (!ids.length) return [];
	const found = await rows<KnowledgeOrgTreeNode>(
		db,
		'knowledge_org_tree',
		{ p_roots: ids, p_viewer: userId, p_up: up },
		'Read organization tree'
	);
	return found
		? found.map((row) => ({
				root_id: row.root_id,
				org_id: row.org_id,
				parent_id: row.parent_id ?? null,
				depth: Number(row.depth ?? 0)
			}))
		: null;
}

/** The ids of these organizations plus everything filed under them. */
export async function expandOrgIds(
	db: KnowledgeDataClient,
	userId: string,
	roots: readonly string[]
): Promise<string[] | null> {
	const tree = await readOrgTree(db, userId, roots);
	return tree ? [...new Set(tree.map((node) => node.org_id))].slice(0, MAX_ORGS) : null;
}

/** Everyone tied to any of these organizations: the one definition of "connected to". */
export async function readOrgPeople(
	db: KnowledgeDataClient,
	userId: string,
	orgIds: readonly string[]
): Promise<KnowledgeOrgPersonLink[] | null> {
	const ids = uuids(orgIds).slice(0, MAX_ORGS);
	if (!ids.length) return [];
	const found = await rows<KnowledgeOrgPersonLink>(
		db,
		'knowledge_org_people',
		{ p_org_ids: ids, p_viewer: userId },
		'Read organization people'
	);
	return found
		? found
				.filter((row) =>
					(KNOWLEDGE_ORG_TIE_PREDICATES as readonly string[]).includes(row.predicate)
				)
				.map((row) => ({
					person_id: row.person_id,
					org_id: row.org_id,
					predicate: row.predicate,
					is_current: row.is_current === true,
					title: row.title ?? null
				}))
		: null;
}

/** The organizations a typed name means (name, whole word, or "also known as"). */
export async function readOrgsMatching(
	db: KnowledgeDataClient,
	userId: string,
	terms: readonly string[]
): Promise<Array<{ org_id: string; name: string }> | null> {
	const cleaned = [
		...new Set(terms.map((term) => String(term ?? '').trim()).filter(Boolean))
	].slice(0, 20);
	if (!cleaned.length) return [];
	const found = await rows<{ org_id: string; name: string }>(
		db,
		'knowledge_orgs_matching',
		{ p_terms: cleaned, p_viewer: userId },
		'Match organizations'
	);
	return found ? found.slice(0, MAX_ORGS) : null;
}

interface NameRow {
	id: string;
	kind: string;
	name: string;
	summary: string | null;
}

/** Names of entries the user may see, active ones only. */
export async function readEntryNames(
	db: KnowledgeDataClient,
	userId: string,
	ids: readonly string[]
): Promise<Map<string, NameRow>> {
	const out = new Map<string, NameRow>();
	for (const group of chunks(uuids(ids), ID_CHUNK)) {
		const { data, error } = await db
			.from('knowledge_entities')
			.select('id, kind, name, summary')
			.in('id', group)
			.eq('status', 'active')
			.or(`scope.eq.public,owner_user_id.eq.${userId}`);
		if (error) fail('Load names', error);
		for (const row of (data ?? []) as NameRow[]) out.set(row.id, row);
	}
	return out;
}

/** Confirmed filing links whose both ends are in `ids`. */
async function readFilingLinks(
	db: KnowledgeDataClient,
	userId: string,
	ids: string[]
): Promise<Array<{ child_id: string; parent_id: string }>> {
	const inside = new Set(ids);
	const seen = new Set<string>();
	const out: Array<{ child_id: string; parent_id: string }> = [];
	for (const group of chunks(ids, ID_CHUNK)) {
		const { data, error } = await db
			.from('knowledge_facts')
			.select('entity_id, object_entity_id')
			.eq('predicate', 'part_of')
			.eq('status', 'active')
			.in('entity_id', group)
			.or(`scope.eq.public,owner_user_id.eq.${userId}`);
		if (error) fail('Load filing links', error);
		for (const row of (data ?? []) as Array<{
			entity_id: string;
			object_entity_id: string | null;
		}>) {
			if (!row.object_entity_id || !inside.has(row.object_entity_id)) continue;
			const key = `${row.entity_id}>${row.object_entity_id}`;
			if (seen.has(key)) continue;
			seen.add(key);
			out.push({ child_id: row.entity_id, parent_id: row.object_entity_id });
		}
	}
	return out;
}

/** Each way up from `id`, top first, without `id` itself. At most `max` paths. */
function pathsUp(
	id: string,
	links: Array<{ child_id: string; parent_id: string }>,
	max = 4
): string[][] {
	const parents = new Map<string, string[]>();
	for (const link of links)
		parents.set(link.child_id, [...(parents.get(link.child_id) ?? []), link.parent_id]);
	const out: string[][] = [];
	const walk = (at: string, trail: string[]) => {
		if (out.length >= max) return;
		const next = (parents.get(at) ?? []).filter((p) => p !== id && !trail.includes(p));
		if (!next.length) {
			if (trail.length) out.push([...trail].reverse());
			return;
		}
		for (const parent of next) walk(parent, [...trail, parent]);
	};
	walk(id, []);
	return out;
}

function tie(link: KnowledgeOrgPersonLink, names: Map<string, NameRow>): KnowledgeOrgTie | null {
	const org = names.get(link.org_id);
	if (!org) return null;
	return {
		how: link.predicate,
		org_id: link.org_id,
		org: org.name,
		current: link.is_current,
		...(link.title ? { title: link.title } : {})
	};
}

/**
 * A name inside another name as whole words ("Recon" in "Recon Malone", not in "Reconcile").
 * Both are name fields the user saved, compared as text; nothing here reads a sentence.
 */
function carriesName(personName: string, orgName: string): boolean {
	const fold = (value: string) =>
		value
			.toLowerCase()
			.split(/[^\p{L}\p{N}]+/u)
			.filter(Boolean);
	const words = fold(personName);
	const want = fold(orgName);
	if (!want.length || words.length <= want.length) return false;
	for (let i = 0; i + want.length <= words.length; i++)
		if (want.every((word, j) => words[i + j] === word)) return true;
	return false;
}

/** Saved contacts whose name carries the organization's name and who are not tied in yet. */
async function readNameSuggestions(
	db: KnowledgeDataClient,
	userId: string,
	orgName: string,
	alreadyIn: Set<string>
): Promise<Array<{ id: string; name: string }>> {
	const name = orgName.trim();
	if (name.length < 4) return [];
	const pattern = `%${name.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
	const { data, error } = await db
		.from('knowledge_entities')
		.select('id, name')
		.eq('owner_user_id', userId)
		.eq('kind', 'person')
		.eq('status', 'active')
		.eq('is_self', false)
		.eq('created_via', 'import')
		.ilike('name', pattern)
		.order('name')
		.limit(SUGGESTION_SCAN);
	if (error) fail('Load name suggestions', error);
	return ((data ?? []) as Array<{ id: string; name: string }>)
		.filter((row) => !alreadyIn.has(row.id) && carriesName(row.name, name))
		.slice(0, SUGGESTION_MAX);
}

export interface KnowledgeOrgContextOptions {
	limit?: number;
	offset?: number;
	/** Skip the contact-name suggestions (later pages, the map). */
	suggestions?: boolean;
}

/**
 * What the entry card and the map show around one entry. For an organization: the paths up,
 * the tree down, and everyone tied to it or to anything under it (paged, direct ties first).
 * For a person: the organizations they are tied to and what those sit inside. Null when the
 * entry does not exist or is not the user's to see.
 */
export async function readOrgContext(
	db: KnowledgeDataClient,
	userId: string,
	entityId: string,
	options: KnowledgeOrgContextOptions = {}
): Promise<KnowledgeOrgContext | null> {
	if (!KNOWLEDGE_UUID_PATTERN.test(entityId)) return null;
	const limit = Math.min(Math.max(options.limit ?? 30, 1), 100);
	const offset = Math.max(options.offset ?? 0, 0);
	const center = (await readEntryNames(db, userId, [entityId])).get(entityId);
	if (!center) return null;
	const base: KnowledgeOrgContext = {
		center: { id: center.id, kind: center.kind, name: center.name },
		paths: [],
		orgs: [],
		links: [],
		people: [],
		people_total: 0,
		ties: [],
		suggestions: []
	};

	if (center.kind === 'person') {
		const { data, error } = await db
			.from('knowledge_facts')
			.select('object_entity_id, predicate, qualifiers, valid_to')
			.eq('entity_id', center.id)
			.in('predicate', [...KNOWLEDGE_ORG_TIE_PREDICATES])
			.in('status', ['active', 'suggested', 'disputed'])
			.not('object_entity_id', 'is', null)
			.or(`scope.eq.public,owner_user_id.eq.${userId}`);
		if (error) fail('Load ties', error);
		const own = (
			(data ?? []) as Array<{
				object_entity_id: string;
				predicate: KnowledgeOrgTieHow;
				qualifiers: Record<string, unknown> | null;
				valid_to: string | null;
			}>
		).map((row) => {
			const q = row.qualifiers ?? {};
			const title = [q.title, q.role].find(
				(value): value is string => typeof value === 'string' && value.trim() !== ''
			);
			return {
				person_id: center.id,
				org_id: row.object_entity_id,
				predicate: row.predicate,
				is_current:
					!row.valid_to && q.current !== false && q.current !== 'false' && !('end' in q),
				title: title?.trim() ?? null
			} satisfies KnowledgeOrgPersonLink;
		});
		if (!own.length) return base;
		const above = await readOrgTree(
			db,
			userId,
			own.map((link) => link.org_id),
			true
		);
		if (!above) return { ...base, unavailable: true };
		const orgIds = [...new Set(above.map((node) => node.org_id))];
		const names = await readEntryNames(db, userId, orgIds);
		const visible = orgIds.filter((id) => names.get(id)?.kind === 'org');
		return {
			...base,
			orgs: visible.map((id) => ({ id, name: names.get(id)!.name, people: 0 })),
			links: await readFilingLinks(db, userId, visible),
			ties: own.flatMap((link) => tie(link, names) ?? [])
		};
	}

	if (center.kind !== 'org') return base;

	const [down, up] = await Promise.all([
		readOrgTree(db, userId, [center.id]),
		readOrgTree(db, userId, [center.id], true)
	]);
	if (!down || !up) return { ...base, unavailable: true };
	const under = [...new Set(down.map((node) => node.org_id))].slice(0, MAX_ORGS);
	const orgIds = [...new Set([...under, ...up.map((node) => node.org_id)])];
	const linked = await readOrgPeople(db, userId, under);
	if (!linked) return { ...base, unavailable: true };

	const byPerson = new Map<string, KnowledgeOrgPersonLink[]>();
	const perOrg = new Map<string, Set<string>>();
	for (const link of linked) {
		byPerson.set(link.person_id, [...(byPerson.get(link.person_id) ?? []), link]);
		perOrg.set(link.org_id, (perOrg.get(link.org_id) ?? new Set<string>()).add(link.person_id));
	}
	const personIds = [...byPerson.keys()].slice(0, MAX_PEOPLE);
	const [names, links] = await Promise.all([
		readEntryNames(db, userId, [...orgIds, ...personIds]),
		readFilingLinks(db, userId, orgIds)
	]);
	const depth = new Map(down.map((node) => [node.org_id, node.depth]));
	const everyone = personIds
		.flatMap((id) => {
			const person = names.get(id);
			if (!person) return [];
			const ties = byPerson
				.get(id)!
				.flatMap((link) => tie(link, names) ?? [])
				// The card's own ties first, then the nearest organization under it.
				.sort(
					(a, b) =>
						(depth.get(a.org_id) ?? 99) - (depth.get(b.org_id) ?? 99) ||
						a.org.localeCompare(b.org)
				);
			if (!ties.length) return [];
			return [
				{
					id,
					name: person.name,
					...(person.summary ? { summary: person.summary } : {}),
					direct: ties.some((t) => t.org_id === center.id),
					ties
				} satisfies KnowledgeOrgContextPerson
			];
		})
		.sort((a, b) => Number(b.direct) - Number(a.direct) || a.name.localeCompare(b.name));

	return {
		...base,
		paths: pathsUp(center.id, links).map((path) =>
			path.flatMap((id) => (names.has(id) ? [{ id, name: names.get(id)!.name }] : []))
		),
		orgs: orgIds.flatMap((id) =>
			names.has(id)
				? [{ id, name: names.get(id)!.name, people: perOrg.get(id)?.size ?? 0 }]
				: []
		),
		links,
		people: everyone.slice(offset, offset + limit),
		people_total: everyone.length,
		suggestions:
			options.suggestions === false || offset > 0
				? []
				: await readNameSuggestions(db, userId, center.name, new Set(byPerson.keys()))
	};
}
