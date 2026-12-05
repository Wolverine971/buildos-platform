// packages/agentic-chat-runtime/src/tools/reach-reads.ts
//
// The two "reach" reads (2026-12-05, docs/research/chat-hierarchy-bench-2026-12-05):
//
//  - open_item:  open any one thing by its id, whatever kind it is. Finds the kind, then hands
//                the read to that kind's existing detail tool, and adds where the item sits and
//                (for a goal, plan or milestone) what is directly inside it.
//  - list_items: list one kind of thing under any place (a project and its sub-projects, a
//                goal, plan, milestone, folder, or everything), with filters, an exact total,
//                and where each row sits.
//
// Access. The worker reads with a service-role client, so nothing here trusts the client:
//  - The kind and the parents come from `resolveWhereItSits`, called with `canReadProject`
//    (the host's `access.assertProjectAccess`), the turn's `userId` and the reader's actor id.
//    An id the reader cannot open is simply absent, the same as an id that does not exist.
//  - open_item then calls the existing detail read, which checks access again on its own.
//  - list_items only ever queries project ids that came from that resolver or from
//    `access.resolveProjectSummaries()` (the same scope the other list tools use).
//
// Links between records are read through `interpretLink` only. Old rows store the same
// meaning under many names, so no edge name is matched by hand here.

import { normalizeDateOnlyInput } from '@buildos/shared-agent-ops/dates/civil-date';
import { interpretLink, type LinkInput } from '@buildos/shared-agent-ops/ontology/link-meaning';
import {
	resolveWhereItSits,
	whereLine,
	type PlaceKind,
	type WhereItSits,
	type WhereItSitsOptions
} from '@buildos/shared-agent-ops/ontology/where-it-sits';
import { isValidUUID } from '@buildos/shared-agent-ops/utils/validation-utils';
import { LIST_ITEMS_UNDER_ERROR, OPEN_ITEM_ID_ERROR, REACH_EVERYTHING } from '../loop/reach-tools';
import {
	AGENTIC_CHAT_NO_READABLE_PROJECTS_SENTINEL,
	AgenticChatToolAccessDeniedError,
	filterReadableProjectSummaries
} from './access-port';
import { getCalendarEventDetails } from './calendar-reads';
import { getKnowledgeEntity } from './knowledge-reads';
import {
	getOntoGoalDetails,
	getOntoMilestoneDetails,
	getOntoPlanDetails,
	getOntoRiskDetails
} from './ontology-detail-reads';
import {
	buildDetailNotFoundPayload,
	getOntoDocumentDetails,
	getOntoProjectDetails,
	type AgenticChatSharedReadContextV1
} from './ontology-reads';
import { fetchTaskAssigneesMapForProjects, getOntoTaskDetails } from './ontology-task-detail';
import { currentRecordsOnly, type RecordScopeEntity } from './record-scope';

// ============================================
// NAMES, ARGS, LIMITS
// ============================================

export {
	LIST_ITEMS_TOOL_NAME,
	LIST_ITEMS_UNDER_ERROR,
	OPEN_ITEM_DETAIL_TOOL_BY_KIND,
	OPEN_ITEM_ID_ERROR,
	OPEN_ITEM_TOOL_NAME,
	REACH_EVERYTHING
} from '../loop/reach-tools';

export interface SharedOpenItemArgs {
	id: string;
}

export const REACH_LIST_KINDS = ['task', 'document', 'goal', 'plan', 'milestone'] as const;
export type ReachListKind = (typeof REACH_LIST_KINDS)[number];

export const REACH_TASK_STATES = ['open', 'done', 'overdue', 'any'] as const;
export type ReachTaskState = (typeof REACH_TASK_STATES)[number];

export interface SharedListItemsArgs {
	/** A project, sub-project, goal, plan, milestone or folder id, or "everything". */
	under: string;
	kind: ReachListKind;
	/** Tasks only. Default 'open'. */
	state?: ReachTaskState;
	/** Tasks only. */
	assigned_to_me?: boolean;
	/** ISO dates, inclusive. Tasks and milestones: due_at. Goals: target_date. */
	due_from?: string;
	due_to?: string;
	limit?: number;
}

/** Most rows `inside` returns for a goal, plan or milestone. */
export const OPEN_ITEM_INSIDE_CAP = 40;
export const LIST_ITEMS_DEFAULT_LIMIT = 25;
export const LIST_ITEMS_MAX_LIMIT = 50;

/** Ids per `.in()` query, so the request URL stays short. */
const ID_CHUNK = 150;
/** Links are read in pages: the server caps one response at this many rows. */
const EDGE_PAGE = 1000;
const EDGE_MAX_PAGES = 20;
/** Deepest walk down home links or the document tree (bad data must not loop). */
const MAX_DEPTH = 64;

type Row = Record<string, any>;

// ============================================
// SHARED HELPERS
// ============================================

function cleanString(value: unknown): string {
	return typeof value === 'string' ? value.trim() : '';
}

/**
 * Access for the resolver. `known` holds project ids this call already proved readable, so the
 * host is not asked about them a second time. Anything else (for example a parent project) is
 * checked through the host's access port. A denial hides the project; any other failure throws.
 */
function whereOptions(
	context: AgenticChatSharedReadContextV1,
	actorId: string,
	known?: ReadonlySet<string>
): WhereItSitsOptions {
	return {
		canReadProject: async (projectId) => {
			if (known?.has(projectId)) return true;
			try {
				await context.access.assertProjectAccess(projectId, 'read');
				return true;
			} catch (error) {
				if (error instanceof AgenticChatToolAccessDeniedError) return false;
				throw error;
			}
		},
		userId: context.userId,
		actorId,
		signal: context.signal
	};
}

async function run(query: any, what: string, signal: AbortSignal | undefined): Promise<Row[]> {
	const pending =
		signal && typeof query.abortSignal === 'function' ? query.abortSignal(signal) : query;
	const { data, error } = await pending;
	if (error) {
		throw error instanceof Error
			? error
			: new Error(`Could not read ${what}: ${error.message ?? 'unknown error'}`);
	}
	return Array.isArray(data) ? (data as Row[]) : [];
}

function chunk<T>(items: readonly T[], size: number): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
	return out;
}

/** The same not-found shape the per-kind detail reads return. */
function itemNotFound(id: string): Record<string, any> {
	return buildDetailNotFoundPayload(
		{ entityType: 'item', idKey: 'id', id },
		{
			reason: 'Nothing you can open has this id. It may have been deleted, or the id may be stale. Use an id from the context or from a tool result.'
		}
	);
}

function placeSummary(place: WhereItSits): { line: string; chain: WhereItSits['chain'] } {
	return {
		line: whereLine(place),
		chain: place.chain.map((step) => ({ kind: step.kind, id: step.id, title: step.title }))
	};
}

/** Milliseconds for sorting by date; undated sorts last. */
function dateRank(value: unknown): number {
	if (typeof value !== 'string' || !value) return Number.POSITIVE_INFINITY;
	const parsed = Date.parse(value);
	return Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;
}

function byDateThenId(dateColumn: string) {
	return (a: Row, b: Row): number =>
		dateRank(a[dateColumn]) - dateRank(b[dateColumn]) ||
		String(a.id).localeCompare(String(b.id));
}

// ============================================
// open_item
// ============================================

/** Kinds whose direct children are listed in `inside`. */
const INSIDE_PARENT_KINDS: ReadonlySet<PlaceKind> = new Set(['goal', 'plan', 'milestone']);

/** One case per entry of OPEN_ITEM_DETAIL_TOOL_BY_KIND (the reach test pins the two together). */
async function openDetails(
	context: AgenticChatSharedReadContextV1,
	place: WhereItSits
): Promise<Record<string, any>> {
	const id = place.id;
	switch (place.kind) {
		case 'task':
			return getOntoTaskDetails(context, { task_id: id });
		case 'goal':
			return getOntoGoalDetails(context, { goal_id: id });
		case 'plan':
			return getOntoPlanDetails(context, { plan_id: id });
		case 'milestone':
			return getOntoMilestoneDetails(context, { milestone_id: id });
		case 'risk':
			return getOntoRiskDetails(context, { risk_id: id });
		case 'document':
			return getOntoDocumentDetails(context, { document_id: id });
		case 'project':
			return getOntoProjectDetails(context, { project_id: id });
		case 'event':
			return getCalendarEventDetails(context, { onto_event_id: id });
		case 'knowledge_entry':
			return getKnowledgeEntity(context, { entity_id: id });
		default:
			// A requirement or a daily brief: no detail read exists, so only what the resolver
			// already proved the reader may see.
			return {
				[place.kind]: {
					id,
					title: place.title,
					...(place.homeProject
						? {
								project_id: place.homeProject.id,
								project_name: place.homeProject.name
							}
						: {})
				},
				message: 'Only the title and where it sits are available for this kind of item.'
			};
	}
}

type InsideRow = { id: string; title: string; state_key: string | null; due_at?: string | null };

/**
 * The tasks, plans and milestones whose home is this goal, plan or milestone. Reads only the
 * links that touch the item (one query), then one query per child kind found.
 */
async function loadInside(
	context: AgenticChatSharedReadContextV1,
	place: WhereItSits
): Promise<Record<string, any> | null> {
	const projectId = place.homeProject?.id;
	if (!projectId) return null;
	const client = context.client as any;
	const id = place.id;

	// `id` is a checked UUID, so it is safe inside the filter text.
	const edges = await run(
		client
			.from('onto_edges')
			.select('src_kind, src_id, rel, dst_kind, dst_id')
			.eq('project_id', projectId)
			.or(`src_id.eq.${id},dst_id.eq.${id}`)
			.limit(EDGE_PAGE),
		'onto_edges',
		context.signal
	);

	const childIds: Record<'task' | 'plan' | 'milestone', Set<string>> = {
		task: new Set(),
		plan: new Set(),
		milestone: new Set()
	};
	for (const edge of edges) {
		const link = interpretLink(edge as LinkInput);
		if (link.meaning !== 'home') continue;
		if (link.parent.kind !== place.kind || link.parent.id !== id) continue;
		const ids = childIds[link.child.kind as 'task' | 'plan' | 'milestone'];
		if (ids && isValidUUID(link.child.id)) ids.add(link.child.id);
	}

	const readChildren = async (
		table: string,
		entity: RecordScopeEntity,
		columns: string,
		ids: Set<string>
	): Promise<Row[]> => {
		if (ids.size === 0) return [];
		const pages = await Promise.all(
			chunk([...ids], ID_CHUNK).map((group) =>
				run(
					currentRecordsOnly(
						client
							.from(table)
							.select(columns)
							.eq('project_id', projectId)
							.in('id', group),
						entity
					),
					table,
					context.signal
				)
			)
		);
		return pages.flat();
	};

	const [milestones, plans, tasks] = await Promise.all([
		readChildren(
			'onto_milestones',
			'milestone',
			'id, title, state_key, due_at',
			childIds.milestone
		),
		readChildren('onto_plans', 'plan', 'id, name, state_key', childIds.plan),
		readChildren('onto_tasks', 'task', 'id, title, state_key, due_at', childIds.task)
	]);

	milestones.sort(byDateThenId('due_at'));
	tasks.sort(byDateThenId('due_at'));
	plans.sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? '')));

	const total = milestones.length + plans.length + tasks.length;
	let room = OPEN_ITEM_INSIDE_CAP;
	const take = (rows: Row[]): Row[] => {
		const kept = rows.slice(0, Math.max(0, room));
		room -= kept.length;
		return kept;
	};
	const dated = (row: Row): InsideRow => ({
		id: row.id,
		title: row.title ?? 'Untitled',
		state_key: row.state_key ?? null,
		due_at: row.due_at ?? null
	});
	// Structure first (milestones, plans), then tasks, so a long task list never hides a plan.
	const shownMilestones = take(milestones).map(dated);
	const shownPlans = take(plans).map(
		(row): InsideRow => ({
			id: row.id,
			title: row.name ?? 'Untitled',
			state_key: row.state_key ?? null
		})
	);
	const shownTasks = take(tasks).map(dated);
	const shown = shownMilestones.length + shownPlans.length + shownTasks.length;

	return {
		total,
		counts: { milestones: milestones.length, plans: plans.length, tasks: tasks.length },
		milestones: shownMilestones,
		plans: shownPlans,
		tasks: shownTasks,
		...(shown < total
			? {
					notice: `Showing ${shown} of ${total} items inside. list_items with under set to this id lists the rest.`
				}
			: {})
	};
}

/**
 * Open any one thing by its id. Returns what the kind's own detail read returns, plus `kind`,
 * `where_it_sits` and, for a goal, plan or milestone, `inside`.
 */
export async function openItem(
	context: AgenticChatSharedReadContextV1,
	args: SharedOpenItemArgs
): Promise<Record<string, any>> {
	const id = cleanString(args?.id).toLowerCase();
	if (!id || !isValidUUID(id)) throw new Error(OPEN_ITEM_ID_ERROR);

	const actorId = await context.access.getActorId();
	const places = await resolveWhereItSits(
		context.client,
		[{ id }],
		whereOptions(context, actorId)
	);
	const place = places.get(id);
	if (!place) return itemNotFound(id);

	let details: Record<string, any>;
	let inside: Record<string, any> | null;
	try {
		[details, inside] = await Promise.all([
			openDetails(context, place),
			INSIDE_PARENT_KINDS.has(place.kind) ? loadInside(context, place) : null
		]);
	} catch (error) {
		// The item left between the two reads (deleted, moved, or access removed).
		if (isGoneError(error)) return itemNotFound(id);
		throw error;
	}
	if (!details || details.found === false) return itemNotFound(id);

	return {
		...details,
		kind: place.kind,
		where_it_sits: placeSummary(place),
		...(inside ? { inside } : {})
	};
}

/** Structured "it is gone" signals from the delegated reads (codes and fixed messages). */
function isGoneError(error: unknown): boolean {
	if (error instanceof AgenticChatToolAccessDeniedError) return true;
	if ((error as { code?: unknown } | null)?.code === 'NOT_FOUND') return true;
	// get_calendar_event_details throws this fixed text for a missing or unreadable event.
	return error instanceof Error && error.message === 'Event not found';
}

// ============================================
// list_items
// ============================================

type ListSource = {
	table: string;
	entity: RecordScopeEntity;
	titleColumn: string;
	/** The kind's own date. Null for kinds with none (documents, plans). */
	dateColumn: string | null;
};

const LIST_SOURCES: Record<ReachListKind, ListSource> = {
	task: { table: 'onto_tasks', entity: 'task', titleColumn: 'title', dateColumn: 'due_at' },
	milestone: {
		table: 'onto_milestones',
		entity: 'milestone',
		titleColumn: 'title',
		dateColumn: 'due_at'
	},
	goal: { table: 'onto_goals', entity: 'goal', titleColumn: 'name', dateColumn: 'target_date' },
	plan: { table: 'onto_plans', entity: 'plan', titleColumn: 'name', dateColumn: null },
	document: {
		table: 'onto_documents',
		entity: 'document',
		titleColumn: 'title',
		dateColumn: null
	}
};

/**
 * Inner join used only for `assigned_to_me`: with the filter on its assignee column, a task
 * the reader is not assigned to drops out in the database, so the count and the cut stay exact.
 */
const TASK_ASSIGNEES_RELATION = 'onto_task_assignees';
const MY_ASSIGNMENT_SELECTION = `${TASK_ASSIGNEES_RELATION}!inner(assignee_actor_id)`;

/** Both ends of every home link followed below are one of these. */
const HOME_EDGE_KINDS = ['goal', 'milestone', 'plan', 'task'] as const;

type ListScope =
	| {
			mode: 'projects';
			title: string;
			projectIds: string[];
			projectNames: Map<string, string>;
	  }
	| {
			mode: 'ids';
			title: string;
			projectId: string;
			projectName: string;
			ids: string[];
			notice?: string;
	  };

type ListFilters = {
	state: ReachTaskState;
	assignedToMe: boolean;
	dueFrom: string | null;
	dueTo: string | null;
	nowIso: string;
	actorId: string;
};

function resolveDateBound(
	value: unknown,
	name: 'due_from' | 'due_to',
	timezone: string | null
): string | null {
	const raw = cleanString(value);
	if (!raw) return null;
	try {
		// A bare date means the whole day in the person's timezone, the same rule writes use.
		return normalizeDateOnlyInput(raw, {
			boundary: name === 'due_from' ? 'start' : 'end',
			timezone,
			datetimeOutput: 'iso'
		});
	} catch {
		throw new Error(
			`list_items ${name} must be an ISO date such as 2026-12-31 (or a full ISO datetime).`
		);
	}
}

/** One project's home links, read in pages so a big project is not cut short. */
async function readHomeEdges(
	context: AgenticChatSharedReadContextV1,
	projectId: string
): Promise<LinkInput[]> {
	const edges: LinkInput[] = [];
	for (let page = 0; page < EDGE_MAX_PAGES; page += 1) {
		const from = page * EDGE_PAGE;
		const rows = await run(
			(context.client as any)
				.from('onto_edges')
				.select('src_kind, src_id, rel, dst_kind, dst_id')
				.eq('project_id', projectId)
				.in('src_kind', HOME_EDGE_KINDS)
				.in('dst_kind', HOME_EDGE_KINDS)
				.order('id', { ascending: true })
				.range(from, from + EDGE_PAGE - 1),
			'onto_edges',
			context.signal
		);
		for (const row of rows) {
			if (row.src_kind && row.src_id && row.dst_kind && row.dst_id && row.rel) {
				edges.push({
					src_kind: row.src_kind,
					src_id: row.src_id,
					rel: row.rel,
					dst_kind: row.dst_kind,
					dst_id: row.dst_id
				});
			}
		}
		if (rows.length < EDGE_PAGE) break;
	}
	return edges;
}

/** Ids of `kind` anywhere below `root`, following home links downward (any depth). */
function descendantIds(
	edges: readonly LinkInput[],
	root: { kind: string; id: string },
	kind: ReachListKind
): string[] {
	const childrenOf = new Map<string, Array<{ kind: string; id: string }>>();
	for (const edge of edges) {
		const link = interpretLink(edge);
		if (link.meaning !== 'home') continue;
		const key = `${link.parent.kind}:${link.parent.id}`;
		const list = childrenOf.get(key);
		if (list) list.push(link.child);
		else childrenOf.set(key, [link.child]);
	}
	const found = new Set<string>();
	const seen = new Set<string>([`${root.kind}:${root.id}`]);
	let level: Array<{ kind: string; id: string }> = [root];
	for (let depth = 0; depth < MAX_DEPTH && level.length > 0; depth += 1) {
		const next: Array<{ kind: string; id: string }> = [];
		for (const node of level) {
			for (const child of childrenOf.get(`${node.kind}:${node.id}`) ?? []) {
				const key = `${child.kind}:${child.id}`;
				if (seen.has(key)) continue;
				seen.add(key);
				if (child.kind === kind && isValidUUID(child.id)) found.add(child.id);
				next.push(child);
			}
		}
		level = next;
	}
	return [...found];
}

/** Ids of every document inside `folderId` in a project's document tree, any depth. */
function folderDescendantIds(docStructure: unknown, folderId: string): string[] {
	const root =
		docStructure && typeof docStructure === 'object' && !Array.isArray(docStructure)
			? (docStructure as Row).root
			: null;
	const found = new Set<string>();
	const collect = (nodes: unknown, depth: number): void => {
		if (!Array.isArray(nodes) || depth > MAX_DEPTH) return;
		for (const node of nodes) {
			if (!node || typeof node !== 'object' || typeof node.id !== 'string') continue;
			if (node.id === folderId || found.has(node.id)) continue;
			if (isValidUUID(node.id)) found.add(node.id);
			collect(node.children, depth + 1);
		}
	};
	const find = (nodes: unknown, depth: number): boolean => {
		if (!Array.isArray(nodes) || depth > MAX_DEPTH) return false;
		for (const node of nodes) {
			if (!node || typeof node !== 'object' || typeof node.id !== 'string') continue;
			if (node.id === folderId) {
				collect(node.children, depth + 1);
				return true;
			}
			if (find(node.children, depth + 1)) return true;
		}
		return false;
	};
	find(root, 0);
	return [...found];
}

async function readableProjectNames(
	context: AgenticChatSharedReadContextV1
): Promise<Map<string, string>> {
	const summaries = filterReadableProjectSummaries(
		await context.access.resolveProjectSummaries()
	);
	const names = new Map<string, string>();
	for (const project of summaries) {
		if (typeof project.id !== 'string' || !project.id) continue;
		names.set(project.id, typeof project.name === 'string' ? project.name : 'Untitled');
	}
	return names;
}

/**
 * The kinds of record that can hold other records. `under` is looked up in these tables only
 * (five lookups, not one per kind of record), so the id of a task, an event or anything else
 * that holds nothing is simply not a place: the same answer as an id that does not exist.
 */
const LISTABLE_PLACE_KINDS: readonly PlaceKind[] = [
	'project',
	'goal',
	'plan',
	'milestone',
	'document'
];

/** Says which places `under` takes, for an id that is none of them or cannot be opened. */
export const LIST_ITEMS_NO_PLACE_REASON =
	'No project, sub-project, goal, plan, milestone or folder you can open has this id. "under" takes the id of one of those, from the context or from a tool result, or the word "everything".';

/** Null when `under` is not a place the reader can open. */
async function resolveListScope(
	context: AgenticChatSharedReadContextV1,
	under: string,
	kind: ReachListKind,
	actorId: string
): Promise<ListScope | null> {
	if (under === REACH_EVERYTHING) {
		const projectNames = await readableProjectNames(context);
		return {
			mode: 'projects',
			title: REACH_EVERYTHING,
			projectIds: [...projectNames.keys()],
			projectNames
		};
	}

	const places = await resolveWhereItSits(
		context.client,
		LISTABLE_PLACE_KINDS.map((placeKind) => ({ id: under, kind: placeKind })),
		whereOptions(context, actorId)
	);
	const place = places.get(under);
	if (!place) return null;

	if (place.kind === 'project') {
		// The project and its direct sub-projects, readable ones only: the readable set comes
		// from the same summaries the other list tools scope by.
		const [readable, children] = await Promise.all([
			readableProjectNames(context),
			run(
				(context.client as any)
					.from('onto_projects')
					.select('id, name')
					.eq('parent_project_id', place.id)
					.is('deleted_at', null),
				'onto_projects',
				context.signal
			)
		]);
		const projectNames = new Map<string, string>([[place.id, place.title]]);
		for (const child of children) {
			if (typeof child.id !== 'string' || !readable.has(child.id)) continue;
			projectNames.set(child.id, readable.get(child.id) ?? child.name ?? 'Untitled');
		}
		return {
			mode: 'projects',
			title: place.title,
			projectIds: [...projectNames.keys()],
			projectNames
		};
	}

	const home = place.homeProject;
	if (home && (place.kind === 'goal' || place.kind === 'plan' || place.kind === 'milestone')) {
		const base = {
			mode: 'ids' as const,
			title: place.title,
			projectId: home.id,
			projectName: home.name
		};
		if (kind === 'document') {
			return {
				...base,
				ids: [],
				notice: `Documents are kept in projects and folders, not under a ${place.kind}. Pass the project id or a folder id as under.`
			};
		}
		const edges = await readHomeEdges(context, home.id);
		return { ...base, ids: descendantIds(edges, place, kind) };
	}

	if (home && place.kind === 'document') {
		if (kind !== 'document') {
			throw new Error(
				`"${place.title}" is a document. A folder holds documents only, so pass kind "document", or pass a project, goal, plan or milestone id as under to list ${kind}s.`
			);
		}
		const rows = await run(
			(context.client as any)
				.from('onto_projects')
				.select('id, doc_structure')
				.eq('id', home.id)
				.is('deleted_at', null)
				.limit(1),
			'onto_projects',
			context.signal
		);
		return {
			mode: 'ids',
			title: place.title,
			projectId: home.id,
			projectName: home.name,
			ids: folderDescendantIds(rows[0]?.doc_structure, place.id)
		};
	}

	return null;
}

function applyListFilters(
	query: any,
	source: ListSource,
	kind: ReachListKind,
	f: ListFilters
): any {
	let q = currentRecordsOnly(query, source.entity);
	if (kind === 'task') {
		// Task states are a fixed enum: todo, in_progress, blocked, done.
		if (f.state === 'done') q = q.eq('state_key', 'done');
		else if (f.state !== 'any') q = q.neq('state_key', 'done');
		// Overdue is the same test the overviews use: still open and due before this instant.
		if (f.state === 'overdue') q = q.lt('due_at', f.nowIso);
		if (f.assignedToMe) q = q.eq(`${TASK_ASSIGNEES_RELATION}.assignee_actor_id`, f.actorId);
	}
	if (source.dateColumn) {
		if (f.dueFrom) q = q.gte(source.dateColumn, f.dueFrom);
		if (f.dueTo) q = q.lte(source.dateColumn, f.dueTo);
	}
	return q;
}

/**
 * List one kind of thing under any place, in three steps, none of them per row: find the place,
 * read the rows (sorted, cut and counted by the database), then for the rows on the page read
 * the assignees (one query) and where each sits (one batched lookup, one link read per
 * project on the page).
 */
export async function listItems(
	context: AgenticChatSharedReadContextV1,
	args: SharedListItemsArgs
): Promise<Record<string, any>> {
	const kind = cleanString(args?.kind) as ReachListKind;
	if (!REACH_LIST_KINDS.includes(kind)) {
		throw new Error(`list_items kind must be one of: ${REACH_LIST_KINDS.join(', ')}.`);
	}
	const underRaw = cleanString(args?.under).toLowerCase();
	if (underRaw !== REACH_EVERYTHING && !isValidUUID(underRaw)) {
		throw new Error(LIST_ITEMS_UNDER_ERROR);
	}
	const stateRaw = cleanString(args?.state) || 'open';
	if (!REACH_TASK_STATES.includes(stateRaw as ReachTaskState)) {
		throw new Error(`list_items state must be one of: ${REACH_TASK_STATES.join(', ')}.`);
	}
	const requestedLimit =
		typeof args?.limit === 'number' && Number.isFinite(args.limit)
			? Math.floor(args.limit)
			: LIST_ITEMS_DEFAULT_LIMIT;
	const limit = Math.min(Math.max(requestedLimit, 1), LIST_ITEMS_MAX_LIMIT);

	const source = LIST_SOURCES[kind];
	const actorId = await context.access.getActorId();
	const filters: ListFilters = {
		state: stateRaw as ReachTaskState,
		assignedToMe: kind === 'task' && args?.assigned_to_me === true,
		dueFrom: resolveDateBound(args?.due_from, 'due_from', context.timezone),
		dueTo: resolveDateBound(args?.due_to, 'due_to', context.timezone),
		nowIso: new Date().toISOString(),
		actorId
	};

	// Step 1: find the place (the resolver's three layers), or the readable projects.
	const scope = await resolveListScope(context, underRaw, kind, actorId);
	if (!scope) {
		return {
			...buildDetailNotFoundPayload(
				{ entityType: 'item', idKey: 'id', id: underRaw },
				{ reason: LIST_ITEMS_NO_PLACE_REASON }
			),
			under: null,
			kind,
			total: 0,
			items: []
		};
	}

	const client = context.client as any;
	const columns = [
		'id',
		source.titleColumn,
		'state_key',
		'project_id',
		source.dateColumn ?? 'updated_at',
		...(filters.assignedToMe ? [MY_ASSIGNMENT_SELECTION] : [])
	].join(', ');

	// Step 2: the rows. One query for a project scope (the database sorts, cuts and counts).
	// For a goal, plan, milestone or folder: one query per 150 ids found under it.
	let rows: Row[];
	let total: number;
	if (scope.mode === 'projects') {
		let query = client.from(source.table).select(columns, { count: 'exact' });
		query =
			scope.projectIds.length > 0
				? query.in('project_id', scope.projectIds)
				: query.eq('project_id', AGENTIC_CHAT_NO_READABLE_PROJECTS_SENTINEL);
		query = applyListFilters(query, source, kind, filters);
		query = source.dateColumn
			? query.order(source.dateColumn, { ascending: true, nullsFirst: false })
			: query.order('updated_at', { ascending: false });
		query = query.order('id', { ascending: true }).limit(limit);
		const pending =
			context.signal && typeof query.abortSignal === 'function'
				? query.abortSignal(context.signal)
				: query;
		const { data, count, error } = await pending;
		if (error) throw error;
		rows = Array.isArray(data) ? (data as Row[]) : [];
		total = typeof count === 'number' ? count : rows.length;
	} else {
		const pages = await Promise.all(
			chunk(scope.ids, ID_CHUNK).map((group) =>
				run(
					applyListFilters(
						client
							.from(source.table)
							.select(columns)
							.eq('project_id', scope.projectId)
							.in('id', group),
						source,
						kind,
						filters
					),
					source.table,
					context.signal
				)
			)
		);
		const all = pages.flat();
		if (source.dateColumn) all.sort(byDateThenId(source.dateColumn));
		else {
			all.sort(
				(a, b) =>
					dateRank(b.updated_at) - dateRank(a.updated_at) ||
					String(a.id).localeCompare(String(b.id))
			);
		}
		total = all.length;
		rows = all.slice(0, limit);
	}

	// Step 3, two reads side by side, for the rows on this page only: who each task is assigned
	// to (one query), and where each row sits (the resolver again, batched over the page).
	const rowProjectIds = [
		...new Set(rows.map((row) => row.project_id).filter((id) => typeof id === 'string'))
	];
	const provenReadable = new Set<string>(
		scope.mode === 'projects' ? scope.projectIds : [scope.projectId]
	);
	const [assignees, places] = await Promise.all([
		kind === 'task'
			? fetchTaskAssigneesMapForProjects(context.client, {
					projectIds: rowProjectIds,
					taskIds: rows.map((row) => row.id)
				})
			: null,
		rows.length > 0
			? resolveWhereItSits(
					context.client,
					rows.map((row) => ({ id: row.id, kind })),
					whereOptions(context, actorId, provenReadable)
				)
			: new Map<string, WhereItSits>()
	]);

	const projectNameOf = (projectId: string): string | null =>
		scope.mode === 'projects'
			? (scope.projectNames.get(projectId) ?? null)
			: projectId === scope.projectId
				? scope.projectName
				: null;

	const items = rows.map((row) => {
		const place = places.get(String(row.id).toLowerCase());
		const projectName = place?.homeProject?.name ?? projectNameOf(row.project_id);
		return {
			kind,
			id: row.id,
			title: row[source.titleColumn] ?? 'Untitled',
			state_key: row.state_key ?? null,
			...(source.dateColumn ? { [source.dateColumn]: row[source.dateColumn] ?? null } : {}),
			project_id: row.project_id,
			project_name: projectName,
			where: place ? whereLine(place) : (projectName ?? ''),
			...(assignees
				? {
						assigned_to: (assignees.get(row.id) ?? []).map(
							(assignee) => assignee.name ?? 'Unnamed'
						)
					}
				: {})
		};
	});

	const notices: string[] = [];
	if (scope.mode === 'ids' && scope.notice) notices.push(scope.notice);
	if (!source.dateColumn && (filters.dueFrom || filters.dueTo)) {
		notices.push(`A ${kind} has no due date, so due_from and due_to were not applied.`);
	}
	if (total > items.length) {
		notices.push(
			`Showing ${items.length} of ${total}. Add a filter or raise limit (max ${LIST_ITEMS_MAX_LIMIT}) to see the rest.`
		);
	}

	return {
		under: scope.title,
		kind,
		...(kind === 'task' ? { state: filters.state } : {}),
		total,
		items,
		...(notices.length > 0 ? { notice: notices.join(' ') } : {})
	};
}
