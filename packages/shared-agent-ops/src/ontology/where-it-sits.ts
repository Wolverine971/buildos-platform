// packages/shared-agent-ops/src/ontology/where-it-sits.ts
/**
 * "Where does this sit?" for any record id.
 *
 * Given ids (with or without their kind), answers: what kind of record it is, its title, its
 * home project (and that project's parent, when it is a sub-project), and its chain of parents.
 *
 * Host-neutral: takes any Supabase client (the person's own client or a service-role client)
 * and imports no web or worker code. Reads only.
 *
 * Three layers of reads, each layer in parallel:
 *   1. find the rows (one query per table)
 *   2. per home project: the project row, its home links, its document tree; owner tasks of events
 *   3. titles of the parents found (goals, milestones, plans, tasks, folders, parent projects)
 *
 * Rules shared with the rest of the product:
 * - Links are read only through `interpretLink` (old rows store the same meaning under many names).
 * - Deleted rows are absent. Archived rows still resolve: an archived task still sits somewhere.
 * - A parent project is named only when the reader can open it.
 */

import { ALLOWED_PARENTS } from './containment-organizer';
import type { EntityKind } from './edge-direction';
import { interpretLink, type LinkEnd, type LinkInput } from './link-meaning';

export type PlaceKind =
	| 'project'
	| 'goal'
	| 'milestone'
	| 'plan'
	| 'task'
	| 'document'
	| 'risk'
	| 'requirement'
	| 'event'
	| 'knowledge_entry'
	| 'daily_brief';

/** `kind` is optional: an id of unknown kind is looked up in every table. */
export type PlaceRef = { id: string; kind?: PlaceKind };

export type PlaceStep = { kind: PlaceKind | 'folder'; id: string; title: string };

export type WhereItSits = {
	kind: PlaceKind;
	id: string;
	title: string;
	/** null for a knowledge entry, a daily brief, or an event with no project */
	homeProject: { id: string; name: string; parent: { id: string; name: string } | null } | null;
	/**
	 * Parents, outermost first, NOT including the item itself: parent project (if any), home
	 * project, then goal / milestone / plan for work items, or folders (documents that hold this
	 * document in the document tree) for a document, or the owner task for an event.
	 */
	chain: PlaceStep[];
};

/** Any Supabase client (typed or not), user-scoped or service-role. Only `from` is used. */
export interface SupabaseLike {
	from(relation: any): any;
}

export type WhereItSitsOptions = {
	/**
	 * Called once per distinct project id found. Return false to hide every item in that project.
	 * Omit when the client already enforces access (a user-scoped RLS client).
	 */
	canReadProject?: (projectId: string) => boolean | Promise<boolean>;
	/**
	 * Required for knowledge entries and daily briefs when canReadProject is given (service-role
	 * callers): rows this user may not see are dropped. With an RLS client it may be omitted.
	 */
	userId?: string;
	/**
	 * The reader's actor id (onto_actors.id, not the user id). Events with no project belong to
	 * an actor, so a service-role caller (canReadProject given) must pass this to resolve them;
	 * without it they are dropped. With an RLS client it may be omitted.
	 */
	actorId?: string;
	signal?: AbortSignal;
};

// ---------------------------------------------------------------------------
// Limits

/** Refs past this many distinct ids are ignored. */
const MAX_REFS = 200;
/** Ids per `.in()` query, so the request URL stays short. */
const ID_CHUNK = 150;
/** Most steps followed up the home links (same cap as the "Where this sits" panel). */
const MAX_HOME_STEPS = 6;
/** Links are read in pages: the server caps one response at this many rows. */
const EDGE_PAGE = 1000;
const EDGE_MAX_PAGES = 20;
/** Deepest document tree walked (bad JSON must not blow the stack). */
const MAX_TREE_DEPTH = 64;
/** A requirement has no title, only its text: the first line, cut to this length. */
const REQUIREMENT_TITLE_LENGTH = 120;

// A structured format check (ids only), not a reading of language.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------------------------------------------------------------------------
// Tables

type Row = Record<string, unknown>;

type Source = {
	table: string;
	titleColumn: string;
	columns: string;
	/** Tables with a `deleted_at` column: deleted rows are never read. */
	softDelete: boolean;
};

/** Lookup order when an id has no kind (ids are unique, so order only matters for bad data). */
const PLACE_KINDS: readonly PlaceKind[] = [
	'project',
	'task',
	'plan',
	'goal',
	'milestone',
	'document',
	'risk',
	'requirement',
	'event',
	'knowledge_entry',
	'daily_brief'
];

const KNOWN_KINDS: ReadonlySet<string> = new Set(PLACE_KINDS);

const SOURCES: Record<PlaceKind, Source> = {
	// A Workspace is a project row with kind = 'workspace': it resolves like any project.
	project: {
		table: 'onto_projects',
		titleColumn: 'name',
		columns: 'id, name, kind, parent_project_id',
		softDelete: true
	},
	goal: {
		table: 'onto_goals',
		titleColumn: 'name',
		columns: 'id, name, project_id',
		softDelete: true
	},
	milestone: {
		table: 'onto_milestones',
		titleColumn: 'title',
		columns: 'id, title, project_id',
		softDelete: true
	},
	plan: {
		table: 'onto_plans',
		titleColumn: 'name',
		columns: 'id, name, project_id',
		softDelete: true
	},
	task: {
		table: 'onto_tasks',
		titleColumn: 'title',
		columns: 'id, title, project_id',
		softDelete: true
	},
	document: {
		table: 'onto_documents',
		titleColumn: 'title',
		columns: 'id, title, project_id',
		softDelete: true
	},
	risk: {
		table: 'onto_risks',
		titleColumn: 'title',
		columns: 'id, title, project_id',
		softDelete: true
	},
	requirement: {
		table: 'onto_requirements',
		titleColumn: 'text',
		columns: 'id, text, project_id',
		softDelete: true
	},
	event: {
		table: 'onto_events',
		titleColumn: 'title',
		columns: 'id, title, project_id, owner_entity_type, owner_entity_id, created_by',
		softDelete: true
	},
	// No deleted_at here: a merged entry is gone (its facts moved to the survivor), a hidden
	// entry is visible to its owner only.
	knowledge_entry: {
		table: 'knowledge_entities',
		titleColumn: 'name',
		columns: 'id, name, scope, status, owner_user_id',
		softDelete: false
	},
	daily_brief: {
		table: 'ontology_daily_briefs',
		titleColumn: 'brief_date',
		columns: 'id, brief_date, user_id',
		softDelete: false
	}
};

/** Kinds that can have a goal / milestone / plan / task above them through home links. */
const KINDS_WITH_HOME_CHAIN: ReadonlySet<PlaceKind> = new Set([
	'task',
	'plan',
	'milestone',
	'risk',
	'requirement'
]);

/**
 * Parents that become chain steps. A project is never a step here: the home project comes from
 * the row's project_id, and project links are not stored as edges.
 */
const CHAIN_PARENT_KINDS: ReadonlySet<string> = new Set(['goal', 'milestone', 'plan', 'task']);

/** Both ends of every home link we follow are one of these, so the link read asks for no others. */
const HOME_EDGE_KINDS: readonly string[] = [
	...new Set([...KINDS_WITH_HOME_CHAIN, ...CHAIN_PARENT_KINDS])
];

// ---------------------------------------------------------------------------
// Small helpers

const text = (value: unknown): string | null =>
	typeof value === 'string' && value.length > 0 ? value : null;

const isRecord = (value: unknown): value is Row =>
	Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const keyOf = (ref: { kind: string; id: string }) => `${ref.kind}:${ref.id}`;

function titleOf(kind: PlaceKind, row: Row): string {
	const raw = text(row[SOURCES[kind].titleColumn])?.trim() ?? '';
	if (kind === 'daily_brief') return raw ? `Daily brief for ${raw}` : 'Daily brief';
	if (kind === 'requirement') {
		const firstLine = raw.split('\n')[0]?.trim() ?? '';
		if (firstLine.length <= REQUIREMENT_TITLE_LENGTH) return firstLine || 'Untitled';
		return `${firstLine.slice(0, REQUIREMENT_TITLE_LENGTH - 3).trimEnd()}...`;
	}
	return raw || 'Untitled';
}

function chunk<T>(items: readonly T[], size: number): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
	return out;
}

function stopIfAborted(signal: AbortSignal | undefined): void {
	if (signal?.aborted) throw signal.reason ?? new Error('Aborted');
}

/** Runs one read. A database error throws (missing rows never do: they are just not returned). */
async function read(query: any, what: string, signal: AbortSignal | undefined): Promise<Row[]> {
	const pending =
		signal && typeof query.abortSignal === 'function' ? query.abortSignal(signal) : query;
	const { data, error } = (await pending) as {
		data: unknown;
		error: { message?: string } | null;
	};
	if (error) throw new Error(`Could not read ${what}: ${error.message ?? 'unknown error'}`);
	return Array.isArray(data) ? (data.filter(isRecord) as Row[]) : [];
}

async function readByIds(
	client: SupabaseLike,
	source: Pick<Source, 'table' | 'softDelete'>,
	columns: string,
	ids: readonly string[],
	signal: AbortSignal | undefined
): Promise<Row[]> {
	if (ids.length === 0) return [];
	const pages = await Promise.all(
		chunk(ids, ID_CHUNK).map((group) => {
			let query = client.from(source.table).select(columns).in('id', group);
			if (source.softDelete) query = query.is('deleted_at', null);
			return read(query, source.table, signal);
		})
	);
	return pages.flat();
}

/** One project's links between work items, read in pages so a big project is not cut short. */
async function readHomeEdges(
	client: SupabaseLike,
	projectId: string,
	signal: AbortSignal | undefined
): Promise<LinkInput[]> {
	const edges: LinkInput[] = [];
	for (let page = 0; page < EDGE_MAX_PAGES; page += 1) {
		const from = page * EDGE_PAGE;
		const rows = await read(
			client
				.from('onto_edges')
				.select('src_kind, src_id, rel, dst_kind, dst_id')
				.eq('project_id', projectId)
				.in('src_kind', HOME_EDGE_KINDS)
				.in('dst_kind', HOME_EDGE_KINDS)
				.order('id', { ascending: true })
				.range(from, from + EDGE_PAGE - 1),
			'onto_edges',
			signal
		);
		for (const row of rows) {
			const src_kind = text(row.src_kind);
			const src_id = text(row.src_id);
			const dst_kind = text(row.dst_kind);
			const dst_id = text(row.dst_id);
			const rel = text(row.rel);
			if (src_kind && src_id && dst_kind && dst_id && rel) {
				edges.push({ src_kind, src_id, dst_kind, dst_id, rel });
			}
		}
		if (rows.length < EDGE_PAGE) break;
	}
	return edges;
}

// ---------------------------------------------------------------------------
// Pure: text line

/** Pure. Plain-text path "A › B › C" of the chain titles. Empty chain gives ''. */
export function whereLine(place: Pick<WhereItSits, 'chain'>): string {
	return place.chain.map((step) => step.title).join(' › ');
}

// ---------------------------------------------------------------------------
// Pure: work-item chain from home links

/** child "kind:id" -> its possible parents (goal / milestone / plan / task only). */
type HomeIndex = Map<string, LinkEnd[]>;

function indexHomeLinks(edges: readonly LinkInput[]): HomeIndex {
	const parentsOf: HomeIndex = new Map();
	for (const edge of edges) {
		const link = interpretLink(edge);
		if (link.meaning !== 'home' || !CHAIN_PARENT_KINDS.has(link.parent.kind)) continue;
		const childKey = keyOf(link.child);
		const list = parentsOf.get(childKey);
		if (list) list.push(link.parent);
		else parentsOf.set(childKey, [link.parent]);
	}
	return parentsOf;
}

/**
 * When an item has several homes, one wins, the same way every time: the nearest kind first
 * (a task's plan before its milestone before its goal, the order in ALLOWED_PARENTS and in the
 * Structure tab), then the lowest id. Link order in the database is not stable, so it is not used.
 */
function primaryParent(childKind: string, candidates: readonly LinkEnd[]): LinkEnd | null {
	const order = ALLOWED_PARENTS[childKind as EntityKind] ?? [];
	const rank = (kind: string) => {
		const index = order.indexOf(kind as EntityKind);
		return index === -1 ? order.length : index;
	};
	let best: LinkEnd | null = null;
	for (const candidate of candidates) {
		if (
			!best ||
			rank(candidate.kind) < rank(best.kind) ||
			(rank(candidate.kind) === rank(best.kind) && candidate.id < best.id)
		) {
			best = candidate;
		}
	}
	return best;
}

function homeChainFromIndex(
	parentsOf: HomeIndex,
	titles: ReadonlyMap<string, string>,
	item: { kind: string; id: string }
): PlaceStep[] {
	// Walk up nearest first: only live homes (ones with a title), never the same record twice.
	const nearestFirst: PlaceStep[] = [];
	const seen = new Set<string>([keyOf(item)]);
	let current: { kind: string; id: string } = item;
	for (let depth = 0; depth < MAX_HOME_STEPS; depth += 1) {
		const candidates = (parentsOf.get(keyOf(current)) ?? []).filter(
			(ref) => titles.has(ref.id) && !seen.has(keyOf(ref))
		);
		const parent = primaryParent(current.kind, candidates);
		if (!parent) break;
		seen.add(keyOf(parent));
		nearestFirst.push({
			kind: parent.kind as PlaceKind,
			id: parent.id,
			title: titles.get(parent.id) || 'Untitled'
		});
		current = parent;
	}

	// Same rule as the Structure tab's path(): a plan or task kept in a goal's milestone reads as
	// "goal › plan". The milestone is a date on the goal's timeline there, not a place, so it is
	// left out. A milestone with no goal above it is the only home the item has, so it stays.
	// When the item itself is a milestone, nothing is left out.
	const last = nearestFirst.length - 1;
	const kept = nearestFirst.filter(
		(step, index) => !(step.kind === 'milestone' && item.kind !== 'milestone' && index < last)
	);
	return kept.reverse();
}

/** Every record that could appear in the item's chain, whichever home wins (to fetch titles). */
function possibleParents(parentsOf: HomeIndex, item: { kind: string; id: string }): LinkEnd[] {
	const found = new Map<string, LinkEnd>();
	const seen = new Set<string>([keyOf(item)]);
	let level: Array<{ kind: string; id: string }> = [item];
	for (let depth = 0; depth < MAX_HOME_STEPS && level.length > 0; depth += 1) {
		const next: LinkEnd[] = [];
		for (const node of level) {
			for (const parent of parentsOf.get(keyOf(node)) ?? []) {
				const parentKey = keyOf(parent);
				if (seen.has(parentKey)) continue;
				seen.add(parentKey);
				found.set(parentKey, parent);
				next.push(parent);
			}
		}
		level = next;
	}
	return [...found.values()];
}

/**
 * Pure: builds the work-item part of a chain (goal/milestone/plan above a task, plan or
 * milestone) from one project's edges and the live titles of possible parents. Nearest parent
 * LAST in the returned array (outermost first).
 *
 * `titles` is keyed by record id and holds live records only: a parent with no title there is
 * treated as gone and the walk looks for another home.
 */
export function homeChainFrom(input: {
	edges: LinkInput[];
	titles: ReadonlyMap<string, string>;
	item: { kind: string; id: string };
}): PlaceStep[] {
	return homeChainFromIndex(indexHomeLinks(input.edges), input.titles, input.item);
}

// ---------------------------------------------------------------------------
// Pure: folder chain from the document tree

/** Ids of the documents that hold `documentId`, outermost first; null when it is not in the tree. */
function folderIdsFor(docStructure: unknown, documentId: string): string[] | null {
	const root = isRecord(docStructure) ? docStructure.root : null;
	const walk = (nodes: unknown, trail: string[]): string[] | null => {
		if (!Array.isArray(nodes) || trail.length > MAX_TREE_DEPTH) return null;
		for (const node of nodes) {
			if (!isRecord(node) || typeof node.id !== 'string') continue;
			if (node.id === documentId) return trail;
			// A document listed inside itself is bad data: do not follow it.
			if (trail.includes(node.id)) continue;
			const below = walk(node.children, [...trail, node.id]);
			if (below) return below;
		}
		return null;
	};
	return walk(root, []);
}

/**
 * Pure: folder chain of a document from a project's doc_structure JSON and document titles.
 * Outermost first. Returns [] when the document is at the root or not in the tree.
 *
 * A folder is a document that holds other documents. `titles` holds live documents only: a
 * folder with no title there (deleted) is left out of the chain.
 */
export function folderChainFrom(input: {
	docStructure: unknown;
	titles: ReadonlyMap<string, string>;
	documentId: string;
}): PlaceStep[] {
	const ids = folderIdsFor(input.docStructure, input.documentId) ?? [];
	return ids
		.filter((id) => input.titles.has(id))
		.map((id) => ({ kind: 'folder' as const, id, title: input.titles.get(id) || 'Untitled' }));
}

// ---------------------------------------------------------------------------
// The resolver

type Found = { kind: PlaceKind; id: string; row: Row };

/**
 * Resolves many refs at once. Unknown ids, deleted rows and unreadable rows are simply absent
 * from the map (never throw for those). Keyed by id (lower case, as the database stores it).
 *
 * Throws only when a read itself fails (database or network error) or the signal aborts.
 */
export async function resolveWhereItSits(
	client: SupabaseLike,
	refs: readonly PlaceRef[],
	options: WhereItSitsOptions = {}
): Promise<Map<string, WhereItSits>> {
	const { canReadProject, userId, actorId, signal } = options;
	const result = new Map<string, WhereItSits>();

	// Which kinds to look in for each id. 'any' = the ref had no (or an unknown) kind.
	const wanted = new Map<string, Set<PlaceKind> | 'any'>();
	for (const ref of refs ?? []) {
		if (!ref || typeof ref.id !== 'string' || !UUID.test(ref.id)) continue;
		const id = ref.id.toLowerCase();
		const known = wanted.get(id);
		if (!known && wanted.size >= MAX_REFS) continue;
		const kind = typeof ref.kind === 'string' && KNOWN_KINDS.has(ref.kind) ? ref.kind : null;
		if (!kind || known === 'any') wanted.set(id, 'any');
		else if (known) known.add(kind);
		else wanted.set(id, new Set([kind]));
	}
	if (wanted.size === 0) return result;
	stopIfAborted(signal);

	// ---- Layer 1: find the rows, one query per table, all at once.
	const rowsByKind = await Promise.all(
		PLACE_KINDS.map((kind) => {
			const ids = [...wanted].filter(([, kinds]) => kinds === 'any' || kinds.has(kind));
			return readByIds(
				client,
				SOURCES[kind],
				SOURCES[kind].columns,
				ids.map(([id]) => id),
				signal
			);
		})
	);
	const found = new Map<string, Found>();
	PLACE_KINDS.forEach((kind, index) => {
		for (const row of rowsByKind[index] ?? []) {
			const id = text(row.id)?.toLowerCase();
			if (!id || found.has(id)) continue;
			const kinds = wanted.get(id);
			if (!kinds || (kinds !== 'any' && !kinds.has(kind))) continue;
			found.set(id, { kind, id, row });
		}
	});
	if (found.size === 0) return result;
	stopIfAborted(signal);

	// ---- Layer 2: everything known per home project, all at once.
	const projectRows = new Map<string, Row>();
	const homeProjectIds = new Set<string>();
	const edgeProjectIds = new Set<string>();
	const treeProjectIds = new Set<string>();
	const ownerTaskIds = new Set<string>();
	for (const item of found.values()) {
		if (item.kind === 'project') {
			projectRows.set(item.id, item.row);
			homeProjectIds.add(item.id);
			continue;
		}
		if (item.kind === 'knowledge_entry' || item.kind === 'daily_brief') continue;
		const projectId = text(item.row.project_id);
		if (!projectId) continue;
		homeProjectIds.add(projectId);
		if (KINDS_WITH_HOME_CHAIN.has(item.kind)) edgeProjectIds.add(projectId);
		if (item.kind === 'document') treeProjectIds.add(projectId);
		if (item.kind === 'event' && item.row.owner_entity_type === 'task') {
			const taskId = text(item.row.owner_entity_id);
			if (taskId && UUID.test(taskId)) ownerTaskIds.add(taskId);
		}
	}

	// One answer per project id, asked once, also reused for parent projects in layer 3.
	const access = new Map<string, Promise<boolean>>();
	const canRead = (projectId: string): Promise<boolean> => {
		let answer = access.get(projectId);
		if (!answer) {
			answer = canReadProject
				? Promise.resolve(canReadProject(projectId)).then((ok) => ok === true)
				: Promise.resolve(true);
			access.set(projectId, answer);
		}
		return answer;
	};

	const projectSource = SOURCES.project;
	// The document tree is big JSON: read it only for projects where a document was asked for.
	const plainProjectIds = [...homeProjectIds].filter(
		(id) => !projectRows.has(id) && !treeProjectIds.has(id)
	);
	const edgeProjectList = [...edgeProjectIds];
	const [, plainProjects, treeProjects, ownerTasks, edgeLists] = await Promise.all([
		Promise.all([...homeProjectIds].map(canRead)),
		readByIds(client, projectSource, projectSource.columns, plainProjectIds, signal),
		readByIds(
			client,
			projectSource,
			`${projectSource.columns}, doc_structure`,
			[...treeProjectIds],
			signal
		),
		readByIds(client, SOURCES.task, SOURCES.task.columns, [...ownerTaskIds], signal),
		Promise.all(edgeProjectList.map((projectId) => readHomeEdges(client, projectId, signal)))
	]);
	stopIfAborted(signal);

	const docStructures = new Map<string, unknown>();
	for (const row of plainProjects) {
		const id = text(row.id);
		if (id) projectRows.set(id, row);
	}
	for (const row of treeProjects) {
		const id = text(row.id);
		if (!id) continue;
		projectRows.set(id, row);
		docStructures.set(id, row.doc_structure);
	}

	// A project counts only when its row came back (live, and visible to this client) and the
	// caller's access check said yes.
	const openProjects = new Set<string>();
	for (const projectId of homeProjectIds) {
		if (projectRows.has(projectId) && (await canRead(projectId))) openProjects.add(projectId);
	}

	const homeIndexes = new Map<string, HomeIndex>();
	edgeProjectList.forEach((projectId, index) => {
		if (openProjects.has(projectId)) {
			homeIndexes.set(projectId, indexHomeLinks(edgeLists[index] ?? []));
		}
	});

	// What layer 3 has to name.
	const parentIdsByKind = new Map<string, Set<string>>();
	const folderIds = new Set<string>();
	const folderIdsByDocument = new Map<string, string[]>();
	for (const item of found.values()) {
		const projectId = text(item.row.project_id);
		if (!projectId || !openProjects.has(projectId)) continue;
		if (KINDS_WITH_HOME_CHAIN.has(item.kind)) {
			const index = homeIndexes.get(projectId);
			for (const parent of index ? possibleParents(index, item) : []) {
				if (!UUID.test(parent.id)) continue;
				const ids = parentIdsByKind.get(parent.kind) ?? new Set<string>();
				ids.add(parent.id);
				parentIdsByKind.set(parent.kind, ids);
			}
		} else if (item.kind === 'document') {
			const ids = (folderIdsFor(docStructures.get(projectId), item.id) ?? []).filter((id) =>
				UUID.test(id)
			);
			folderIdsByDocument.set(item.id, ids);
			for (const id of ids) folderIds.add(id);
		}
	}
	const parentProjectIdOf = (projectId: string): string | null => {
		const parentId = text(projectRows.get(projectId)?.parent_project_id);
		return parentId && parentId !== projectId && UUID.test(parentId) ? parentId : null;
	};
	const parentProjectIds = new Set<string>();
	for (const projectId of openProjects) {
		const parentId = parentProjectIdOf(projectId);
		if (parentId) parentProjectIds.add(parentId);
	}

	// ---- Layer 3: titles of the parents found, one query per table, all at once.
	const chainKinds = [...parentIdsByKind.keys()].filter(
		(kind): kind is PlaceKind => CHAIN_PARENT_KINDS.has(kind) && KNOWN_KINDS.has(kind)
	);
	const [, parentTitleRows, folderRows, parentProjects] = await Promise.all([
		Promise.all([...parentProjectIds].map(canRead)),
		Promise.all(
			chainKinds.map((kind) =>
				readByIds(
					client,
					SOURCES[kind],
					SOURCES[kind].columns,
					[...(parentIdsByKind.get(kind) ?? [])],
					signal
				)
			)
		),
		readByIds(client, SOURCES.document, SOURCES.document.columns, [...folderIds], signal),
		readByIds(
			client,
			projectSource,
			'id, name',
			[...parentProjectIds].filter((id) => !projectRows.has(id)),
			signal
		)
	]);
	stopIfAborted(signal);

	// Titles are kept per project: a link that points into another project never lends a title.
	const titlesByProject = new Map<string, Map<string, string>>();
	const remember = (kind: PlaceKind, row: Row) => {
		const id = text(row.id);
		const projectId = text(row.project_id);
		if (!id || !projectId) return;
		const titles = titlesByProject.get(projectId) ?? new Map<string, string>();
		titles.set(id, titleOf(kind, row));
		titlesByProject.set(projectId, titles);
	};
	chainKinds.forEach((kind, index) => {
		for (const row of parentTitleRows[index] ?? []) remember(kind, row);
	});
	for (const row of folderRows) remember('document', row);
	const noTitles: ReadonlyMap<string, string> = new Map();

	const ownerTaskById = new Map<string, Row>();
	for (const row of ownerTasks) {
		const id = text(row.id);
		if (id) ownerTaskById.set(id, row);
	}

	const parentProjectNames = new Map<string, string>();
	for (const row of parentProjects) {
		const id = text(row.id);
		if (id) parentProjectNames.set(id, titleOf('project', row));
	}
	for (const parentId of parentProjectIds) {
		const row = projectRows.get(parentId);
		if (row) parentProjectNames.set(parentId, titleOf('project', row));
	}
	const openParents = new Set<string>();
	for (const parentId of parentProjectIds) {
		if (parentProjectNames.has(parentId) && (await canRead(parentId)))
			openParents.add(parentId);
	}

	// ---- Put each answer together.
	const homeOf = (projectId: string): NonNullable<WhereItSits['homeProject']> => {
		const parentId = parentProjectIdOf(projectId);
		return {
			id: projectId,
			name: titleOf('project', projectRows.get(projectId) ?? {}),
			parent:
				parentId && openParents.has(parentId)
					? { id: parentId, name: parentProjectNames.get(parentId) ?? 'Untitled' }
					: null
		};
	};
	const parentStep = (home: NonNullable<WhereItSits['homeProject']>): PlaceStep[] =>
		home.parent ? [{ kind: 'project', id: home.parent.id, title: home.parent.name }] : [];
	const projectSteps = (home: NonNullable<WhereItSits['homeProject']>): PlaceStep[] => [
		...parentStep(home),
		{ kind: 'project', id: home.id, title: home.name }
	];

	// Same order as the refs came in.
	for (const id of wanted.keys()) {
		const item = found.get(id);
		if (!item) continue;
		const { kind, row } = item;
		const title = titleOf(kind, row);

		if (kind === 'project') {
			if (!openProjects.has(id)) continue;
			const home = homeOf(id);
			result.set(id, { kind, id, title, homeProject: home, chain: parentStep(home) });
			continue;
		}

		if (kind === 'knowledge_entry') {
			// A merged entry is a pointer to another entry, not a record of its own.
			if (row.status === 'merged') continue;
			if (userId) {
				// Same rule as the database policy: your own entries, plus public ones not hidden.
				const mine = row.owner_user_id === userId;
				const publicAndShown = row.scope === 'public' && row.status !== 'hidden';
				if (!mine && !publicAndShown) continue;
			} else if (canReadProject) {
				continue;
			}
			result.set(id, { kind, id, title, homeProject: null, chain: [] });
			continue;
		}

		if (kind === 'daily_brief') {
			if (userId ? row.user_id !== userId : Boolean(canReadProject)) continue;
			result.set(id, { kind, id, title, homeProject: null, chain: [] });
			continue;
		}

		const projectId = text(row.project_id);

		if (!projectId) {
			// Only a personal calendar event has no project. Same rule as the database policy:
			// it belongs to the actor who created it. A service-role caller must prove who that is.
			if (kind !== 'event') continue;
			if (canReadProject) {
				const ownedByActor =
					Boolean(actorId) &&
					row.created_by === actorId &&
					(row.owner_entity_type === 'standalone' ||
						(row.owner_entity_type === 'actor' && row.owner_entity_id === actorId));
				if (!ownedByActor) continue;
			}
			result.set(id, { kind, id, title, homeProject: null, chain: [] });
			continue;
		}

		if (!openProjects.has(projectId)) continue;
		const home = homeOf(projectId);
		const chain = projectSteps(home);
		const titles = titlesByProject.get(projectId) ?? noTitles;

		if (KINDS_WITH_HOME_CHAIN.has(kind)) {
			const index = homeIndexes.get(projectId);
			if (index) chain.push(...homeChainFromIndex(index, titles, item));
		} else if (kind === 'document') {
			for (const folderId of folderIdsByDocument.get(id) ?? []) {
				const folderTitle = titles.get(folderId);
				if (folderTitle) chain.push({ kind: 'folder', id: folderId, title: folderTitle });
			}
		} else if (kind === 'event' && row.owner_entity_type === 'task') {
			// The owner task is shown only when it is live and in the same project as the event.
			const task = ownerTaskById.get(text(row.owner_entity_id) ?? '');
			if (task && text(task.project_id) === projectId) {
				chain.push({ kind: 'task', id: text(task.id)!, title: titleOf('task', task) });
			}
		}

		result.set(id, { kind, id, title, homeProject: home, chain });
	}

	return result;
}
