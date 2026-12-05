// packages/agentic-chat-runtime/src/context/you-are-here-frame.ts
/**
 * "You Are Here": the short set of facts a chat gets about the one item it was opened on.
 *
 * A chat opened on a task, goal, plan, milestone, document or calendar event was told the
 * item's fields and its project, but not where the item sits (its goal, plan, folder), what is
 * next to it, or, in a shared project, which tasks belong to the signed-in person. This module
 * loads those facts. It is deliberately small: a paid test on 2026-12-05
 * (docs/research/chat-hierarchy-bench-2026-12-05) showed that a long map of the whole account
 * does not help the production model, so nothing here describes the project tree.
 *
 * Rules:
 * - Reads only, through the signed-in person's own client, so sharing rules apply.
 * - Links are read only through `interpretLink`: never by matching link names here.
 * - Every read fails open. A part that cannot be read is left out, never fatal.
 * - The frame is null when there is nothing to say, so a plain chat is unchanged.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@buildos/shared-types';
import { ALLOWED_PARENTS } from '@buildos/shared-agent-ops/ontology/containment-organizer';
import type { EntityKind } from '@buildos/shared-agent-ops/ontology/edge-direction';
import { interpretLink, type LinkEnd } from '@buildos/shared-agent-ops/ontology/link-meaning';
import {
	resolveWhereItSits,
	type PlaceRef,
	type WhereItSits
} from '@buildos/shared-agent-ops/ontology/where-it-sits';
import type {
	FrameItem,
	FrameList,
	FramePlace,
	LinkedEdge,
	YouAreHereFrame
} from './context-models';

export const FRAME_LIMITS = Object.freeze({
	/** Other tasks beside a focused task, or items under a focused goal, plan or milestone. */
	neighbors: 8,
	/** Tasks that come before or after a focused task. */
	sequence: 4,
	/** Tasks linked to a focused document. */
	linkedTasks: 5,
	/** The signed-in person's open tasks in a shared project. */
	assigned: 15,
	/** Links read for one container when looking for what else sits under it. */
	containerEdges: 400,
	/** Tasks under one container that are read to pick the neighbors from. */
	containerChildren: 150
});

type Db = SupabaseClient<Database>;
type Row = Record<string, unknown>;

/** Reports a failed read to the loader's error callback. Must not throw. */
export type FrameReport = (
	stage: string,
	error: unknown,
	metadata?: Record<string, unknown>
) => void;

// A structured format check (ids only), not a reading of language.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** States that mean the work is finished or dropped (same list the context loader uses). */
const CLOSED_STATES: ReadonlySet<string> = new Set([
	'done',
	'completed',
	'closed',
	'archived',
	'cancelled',
	'canceled',
	'abandoned'
]);

/** Kinds a project chat can be opened on. */
const FOCUS_KINDS = [
	'task',
	'goal',
	'plan',
	'milestone',
	'document',
	'risk',
	'requirement'
] as const;
type FocusKind = (typeof FOCUS_KINDS)[number];

function isFocusKind(value: string | null | undefined): value is FocusKind {
	return (FOCUS_KINDS as readonly string[]).includes(value ?? '');
}

const text = (value: unknown): string | null =>
	typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;

const isRecord = (value: unknown): value is Row =>
	Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const keyOf = (ref: { kind: string; id: string }) => `${ref.kind}:${ref.id.toLowerCase()}`;

function isOpen(item: { state_key?: string | null }, row?: Row): boolean {
	if (row?.completed_at) return false;
	return !CLOSED_STATES.has((item.state_key ?? '').trim().toLowerCase());
}

function toItem(kind: string, row: Row): FrameItem | null {
	const id = text(row.id);
	if (!id) return null;
	// A requirement has no title, only its text: its first line stands in.
	const title =
		text(row.title) ?? text(row.name) ?? text(row.text)?.split('\n')[0]?.trim() ?? 'Untitled';
	return {
		kind,
		id,
		title,
		state_key: text(row.state_key),
		date: text(row.due_at) ?? text(row.target_date)
	};
}

/** Open first, then the soonest date, then by title, so the cut is the same every time. */
function byOpenThenDate(open: ReadonlyMap<string, boolean>) {
	return (a: FrameItem, b: FrameItem): number => {
		const openA = open.get(a.id) ?? true;
		const openB = open.get(b.id) ?? true;
		if (openA !== openB) return openA ? -1 : 1;
		if (a.date !== b.date) {
			if (!a.date) return 1;
			if (!b.date) return -1;
			return a.date < b.date ? -1 : 1;
		}
		return a.title.localeCompare(b.title) || (a.id < b.id ? -1 : 1);
	};
}

function capped(items: FrameItem[], limit: number): FrameList {
	return { items: items.slice(0, limit), total: items.length };
}

// ---------------------------------------------------------------------------
// Where it sits

/** The parents of a resolved record, outermost first. */
export function pathOf(place: WhereItSits | null | undefined): FramePlace[] {
	return (place?.chain ?? []).map((step) => ({
		kind: step.kind,
		id: step.id,
		title: step.title
	}));
}

/**
 * Where each record sits. Never rejects: a failed lookup is reported and comes back as an
 * empty map, so callers can start it early and await it later.
 */
export async function lookUpPlaces(
	supabase: Db,
	refs: PlaceRef[],
	report: FrameReport
): Promise<Map<string, WhereItSits>> {
	if (refs.length === 0) return new Map();
	try {
		return await resolveWhereItSits(supabase, refs);
	} catch (error) {
		report('query.frame.where_it_sits', error, { ids: refs.map((ref) => ref.id) });
		return new Map();
	}
}

/**
 * Starts the lookup for the item a project chat is focused on. The loader calls this only
 * after the project context read has returned that item, beside its other follow-up reads.
 */
export function startFocusPlaceLookup(
	supabase: Db,
	focusKind: string | null | undefined,
	focusId: string | null | undefined,
	report: FrameReport
): Promise<WhereItSits | null> | null {
	if (!isFocusKind(focusKind) || !focusId || !UUID.test(focusId)) return null;
	return lookUpPlaces(supabase, [{ id: focusId, kind: focusKind }], report).then(
		(places) => places.get(focusId.toLowerCase()) ?? null
	);
}

// ---------------------------------------------------------------------------
// Pure: what the focused item's own links say

export type FocusLinks = {
	/** The nearest live plan, milestone or goal the item is filed under. */
	container: FramePlace | null;
	/** Items filed directly under the focused item, open ones first. */
	inside: FrameItem[];
	/** Items of the same kind that come before the focused item. */
	waitsOn: FrameItem[];
	/** Items of the same kind that come after the focused item. */
	comesBefore: FrameItem[];
	/** Tasks linked to a focused document. */
	linkedTasks: FrameItem[];
};

/**
 * Reads the links that touch the focused item (the project context read returns them with the
 * records at their other ends). A link whose other end is not among those records points at
 * something deleted or archived and is skipped.
 */
export function readFocusLinks(input: {
	focusKind: string;
	focusId: string;
	edges: readonly LinkedEdge[] | null | undefined;
	linkedEntities: Record<string, unknown> | null | undefined;
}): FocusLinks {
	const focus = { kind: input.focusKind, id: input.focusId };
	const focusKey = keyOf(focus);
	const items = new Map<string, FrameItem>();
	const open = new Map<string, boolean>();
	for (const [kind, rows] of Object.entries(input.linkedEntities ?? {})) {
		if (!Array.isArray(rows)) continue;
		for (const row of rows) {
			if (!isRecord(row)) continue;
			const item = toItem(kind, row);
			if (!item) continue;
			items.set(keyOf(item), item);
			open.set(item.id, isOpen(item, row));
		}
	}
	const live = (end: LinkEnd): FrameItem | null =>
		typeof end.id === 'string' && typeof end.kind === 'string'
			? (items.get(keyOf(end)) ?? null)
			: null;
	const isFocus = (end: LinkEnd) =>
		typeof end.id === 'string' && typeof end.kind === 'string' && keyOf(end) === focusKey;

	const parents = new Map<string, FrameItem>();
	const inside = new Map<string, FrameItem>();
	const waitsOn = new Map<string, FrameItem>();
	const comesBefore = new Map<string, FrameItem>();
	const linkedTasks = new Map<string, FrameItem>();
	const add = (into: Map<string, FrameItem>, item: FrameItem | null) => {
		if (item) into.set(keyOf(item), item);
	};

	for (const edge of input.edges ?? []) {
		if (!isRecord(edge) || typeof edge.rel !== 'string') continue;
		if (typeof edge.src_id !== 'string' || typeof edge.dst_id !== 'string') continue;
		if (typeof edge.src_kind !== 'string' || typeof edge.dst_kind !== 'string') continue;
		const link = interpretLink(edge);
		if (link.meaning === 'home') {
			if (isFocus(link.child)) add(parents, live(link.parent));
			else if (isFocus(link.parent)) add(inside, live(link.child));
		} else if (link.meaning === 'comes_before') {
			if (isFocus(link.to)) add(waitsOn, live(link.from));
			else if (isFocus(link.from)) add(comesBefore, live(link.to));
		} else if (link.meaning === 'uses_document') {
			if (isFocus(link.document) && link.work.kind === 'task')
				add(linkedTasks, live(link.work));
		}
	}

	// When an item has several homes the nearest kind wins (a task's plan before its milestone
	// before its goal: the order in ALLOWED_PARENTS), then the lowest id. Same rule as the
	// "Where this sits" resolver, so the path and the neighbors agree.
	const order = ALLOWED_PARENTS[input.focusKind as EntityKind] ?? [];
	const rank = (kind: string) => {
		const index = order.indexOf(kind as EntityKind);
		return index === -1 ? order.length : index;
	};
	let container: FrameItem | null = null;
	for (const candidate of parents.values()) {
		if (
			!container ||
			rank(candidate.kind) < rank(container.kind) ||
			(rank(candidate.kind) === rank(container.kind) && candidate.id < container.id)
		) {
			container = candidate;
		}
	}

	const sort = byOpenThenDate(open);
	return {
		container: container
			? { kind: container.kind, id: container.id, title: container.title }
			: null,
		inside: [...inside.values()].sort(sort),
		waitsOn: [...waitsOn.values()].sort(sort),
		comesBefore: [...comesBefore.values()].sort(sort),
		linkedTasks: [...linkedTasks.values()].sort(sort)
	};
}

// ---------------------------------------------------------------------------
// Reads

/**
 * Names of the people each task is assigned to. A task with no rows is assigned to nobody
 * (an empty list). Null when the read failed, so "not loaded" is never shown as "nobody".
 */
export async function loadAssigneeNames(
	supabase: Db,
	input: {
		projectId: string;
		taskIds: string[];
		/** Names by actor id from the project's member list, for an actor row that has none. */
		memberNames?: ReadonlyMap<string, string>;
	},
	report: FrameReport
): Promise<Map<string, string[]> | null> {
	const taskIds = input.taskIds.filter((id) => UUID.test(id));
	const names = new Map<string, string[]>(taskIds.map((id) => [id, []]));
	if (taskIds.length === 0) return names;
	try {
		const { data, error } = await (supabase as any)
			.from('onto_task_assignees')
			.select(
				'task_id, assignee_actor_id, assignee:onto_actors!onto_task_assignees_assignee_actor_id_fkey(id, name)'
			)
			.eq('project_id', input.projectId)
			.in('task_id', taskIds)
			.order('created_at', { ascending: true });
		if (error) {
			report('query.frame.task_assignees', error, { projectId: input.projectId });
			return null;
		}
		for (const row of Array.isArray(data) ? data : []) {
			if (!isRecord(row)) continue;
			const taskId = text(row.task_id);
			const list = taskId ? names.get(taskId) : undefined;
			if (!list) continue;
			const actor = Array.isArray(row.assignee) ? row.assignee[0] : row.assignee;
			const actorId = text(row.assignee_actor_id);
			const name =
				(isRecord(actor) ? text(actor.name) : null) ??
				(actorId ? input.memberNames?.get(actorId) : null) ??
				'a member with no name';
			if (!list.includes(name)) list.push(name);
		}
		return names;
	} catch (error) {
		report('query.frame.task_assignees', error, { projectId: input.projectId });
		return null;
	}
}

/**
 * The other tasks filed under the same plan, milestone or goal as a focused task: the
 * container's links first, then those tasks (one dependent read).
 */
export async function loadBesideTasks(
	supabase: Db,
	input: { projectId: string; container: FramePlace; focusTaskId: string },
	report: FrameReport
): Promise<(FrameList & { container: FramePlace }) | null> {
	const { projectId, container, focusTaskId } = input;
	if (!UUID.test(container.id) || !UUID.test(projectId)) return null;
	const metadata = { projectId, containerId: container.id };
	try {
		const edges = await (supabase as any)
			.from('onto_edges')
			.select('src_kind, src_id, rel, dst_kind, dst_id')
			.eq('project_id', projectId)
			.or(`src_id.eq.${container.id},dst_id.eq.${container.id}`)
			.order('id', { ascending: true })
			.limit(FRAME_LIMITS.containerEdges);
		if (edges.error) {
			report('query.frame.container_links', edges.error, metadata);
			return null;
		}
		const containerKey = keyOf(container);
		const taskIds = new Set<string>();
		for (const edge of Array.isArray(edges.data) ? edges.data : []) {
			if (!isRecord(edge) || typeof edge.rel !== 'string') continue;
			if (typeof edge.src_id !== 'string' || typeof edge.dst_id !== 'string') continue;
			if (typeof edge.src_kind !== 'string' || typeof edge.dst_kind !== 'string') continue;
			const link = interpretLink(edge as LinkedEdge);
			if (link.meaning !== 'home' || keyOf(link.parent) !== containerKey) continue;
			if (link.child.kind !== 'task' || !UUID.test(link.child.id)) continue;
			if (link.child.id.toLowerCase() === focusTaskId.toLowerCase()) continue;
			taskIds.add(link.child.id);
			if (taskIds.size >= FRAME_LIMITS.containerChildren) break;
		}
		if (taskIds.size === 0) return { container, items: [], total: 0 };

		const tasks = await (supabase as any)
			.from('onto_tasks')
			.select('id, title, state_key, due_at, completed_at')
			.eq('project_id', projectId)
			.in('id', [...taskIds])
			.is('deleted_at', null)
			.is('archived_at', null);
		if (tasks.error) {
			report('query.frame.beside_tasks', tasks.error, metadata);
			return null;
		}
		const open = new Map<string, boolean>();
		const items: FrameItem[] = [];
		for (const row of Array.isArray(tasks.data) ? tasks.data : []) {
			if (!isRecord(row)) continue;
			const item = toItem('task', row);
			if (!item) continue;
			items.push(item);
			open.set(item.id, isOpen(item, row));
		}
		items.sort(byOpenThenDate(open));
		return { container, ...capped(items, FRAME_LIMITS.neighbors) };
	} catch (error) {
		report('query.frame.beside_tasks', error, metadata);
		return null;
	}
}

/**
 * The open tasks in one project that are assigned to one person, soonest due first, with the
 * full count. The inner join on the assignee means a task they are not assigned to drops out
 * in the database, so the count and the cut are exact.
 */
export async function loadAssignedOpenTasks(
	supabase: Db,
	input: { projectId: string; actorId: string; openTaskStates: readonly string[] },
	report: FrameReport
): Promise<FrameList | null> {
	const metadata = { projectId: input.projectId };
	try {
		const { data, error, count } = await (supabase as any)
			.from('onto_tasks')
			.select('id, title, state_key, due_at, onto_task_assignees!inner(assignee_actor_id)', {
				count: 'exact'
			})
			.eq('project_id', input.projectId)
			.eq('onto_task_assignees.assignee_actor_id', input.actorId)
			.is('deleted_at', null)
			.is('archived_at', null)
			.is('completed_at', null)
			.in('state_key', input.openTaskStates)
			.order('due_at', { ascending: true, nullsFirst: false })
			.order('id', { ascending: true })
			.limit(FRAME_LIMITS.assigned);
		if (error) {
			report('query.frame.assigned_to_viewer', error, metadata);
			return null;
		}
		const items = (Array.isArray(data) ? data : [])
			.filter(isRecord)
			.map((row) => toItem('task', row))
			.filter((item): item is FrameItem => item !== null);
		return {
			items,
			total: typeof count === 'number' ? Math.max(count, items.length) : items.length
		};
	} catch (error) {
		report('query.frame.assigned_to_viewer', error, metadata);
		return null;
	}
}

// ---------------------------------------------------------------------------
// A project chat

export type ProjectFrameInput = {
	supabase: Db;
	projectId: string;
	/** The item the chat is focused on, when the project context read returned it. */
	focusKind: string | null;
	focusId: string | null;
	/** From startFocusPlaceLookup: already running. */
	focusPlace: Promise<WhereItSits | null> | null;
	/** Links touching the focused item and the records at their other ends. */
	edges: readonly LinkedEdge[] | null | undefined;
	linkedEntities: Record<string, unknown> | null | undefined;
	members: ReadonlyArray<{ actor_id?: string | null; actor_name?: string | null }>;
	/** The signed-in person's actor id (null when it could not be resolved). */
	viewerActorId: Promise<string | null>;
	openTaskStates: readonly string[];
	report: FrameReport;
};

/**
 * The frame for a project chat, or null when there is nothing to say. Everything here runs
 * side by side: the focused item's assignees, its neighbors, the paths of a document's linked
 * tasks, and the signed-in person's own open tasks when someone else is a member too.
 */
export async function loadProjectFrame(input: ProjectFrameInput): Promise<YouAreHereFrame | null> {
	const { supabase, projectId, report } = input;
	try {
		const focusKind = isFocusKind(input.focusKind) ? input.focusKind : null;
		const focusId =
			focusKind && input.focusId && UUID.test(input.focusId) ? input.focusId : null;
		const links =
			focusKind && focusId
				? readFocusLinks({
						focusKind,
						focusId,
						edges: input.edges,
						linkedEntities: input.linkedEntities
					})
				: null;
		const memberNames = new Map<string, string>();
		for (const member of input.members) {
			const actorId = text(member.actor_id);
			const name = text(member.actor_name);
			if (actorId && name) memberNames.set(actorId, name);
		}
		const focusTaskId = focusKind === 'task' ? focusId : null;
		const linkedTasks =
			focusKind === 'document' && links
				? links.linkedTasks.slice(0, FRAME_LIMITS.linkedTasks)
				: [];

		const [place, assignees, beside, linkedPlaces, assigned] = await Promise.all([
			input.focusPlace ?? Promise.resolve(null),
			focusTaskId
				? loadAssigneeNames(
						supabase,
						{ projectId, taskIds: [focusTaskId], memberNames },
						report
					)
				: Promise.resolve(null),
			focusTaskId && links?.container
				? loadBesideTasks(
						supabase,
						{ projectId, container: links.container, focusTaskId },
						report
					)
				: Promise.resolve(null),
			lookUpPlaces(
				supabase,
				linkedTasks.map((task) => ({ id: task.id, kind: 'task' as const })),
				report
			),
			// One dependent read, chained off the actor lookup the loader already makes: a project
			// with no other member skips it, so a solo project pays nothing.
			input.viewerActorId.then((actorId) =>
				actorId &&
				input.members.some((member) => {
					const memberActor = text(member.actor_id);
					return memberActor !== null && memberActor !== actorId;
				})
					? loadAssignedOpenTasks(
							supabase,
							{ projectId, actorId, openTaskStates: input.openTaskStates },
							report
						)
					: null
			)
		]);

		const frame: YouAreHereFrame = {};
		// Only a place in this project counts: the project context read is what authorized it.
		if (place && place.homeProject?.id === projectId && place.kind === focusKind) {
			frame.path = pathOf(place);
		}
		if (focusTaskId && links) {
			const task: NonNullable<YouAreHereFrame['task']> = {};
			const names = assignees?.get(focusTaskId);
			if (names) task.assignees = names;
			if (links.waitsOn.length > 0)
				task.waits_on = capped(links.waitsOn, FRAME_LIMITS.sequence);
			if (links.comesBefore.length > 0)
				task.comes_before = capped(links.comesBefore, FRAME_LIMITS.sequence);
			if (beside) task.beside = beside;
			if (Object.keys(task).length > 0) frame.task = task;
		}
		if (links && (focusKind === 'goal' || focusKind === 'plan' || focusKind === 'milestone')) {
			if (links.inside.length > 0)
				frame.inside = capped(links.inside, FRAME_LIMITS.neighbors);
		}
		if (focusKind === 'document' && links && links.linkedTasks.length > 0) {
			frame.linked_tasks = {
				items: linkedTasks.map((task) => ({
					...task,
					path: pathOf(linkedPlaces.get(task.id.toLowerCase()))
				})),
				total: links.linkedTasks.length
			};
		}
		if (assigned) frame.assigned_to_viewer = assigned;
		return Object.keys(frame).length > 0 ? frame : null;
	} catch (error) {
		report('query.frame.project', error, { projectId });
		return null;
	}
}

/**
 * Drops every project step the caller has not confirmed the person can open. With the
 * person's own client the path lookup already hides a parent they cannot open; this keeps
 * the same promise for a caller that reads with full access, and keeps You Are Here in step
 * with Project Hierarchy (a parent is named in both or in neither).
 */
export function keepOpenProjectSteps(
	frame: YouAreHereFrame | null,
	openProjectIds: ReadonlySet<string>
): YouAreHereFrame | null {
	if (!frame) return null;
	const keep = (steps: FramePlace[]) =>
		steps.filter((step) => step.kind !== 'project' || openProjectIds.has(step.id));
	return {
		...frame,
		...(frame.path ? { path: keep(frame.path) } : {}),
		...(frame.linked_tasks
			? {
					linked_tasks: {
						...frame.linked_tasks,
						items: frame.linked_tasks.items.map((item) => ({
							...item,
							path: keep(item.path)
						}))
					}
				}
			: {})
	};
}

// ---------------------------------------------------------------------------
// A calendar chat opened from an event

/**
 * The frame for a calendar chat opened from an event that was made for a task: the event's
 * path (project, then that task) and one line's worth about the task. Null for any other
 * event: the Calendar section already names the event's project.
 *
 * `opened` is the read of the event row the calendar view already makes. The path lookup
 * runs beside it; the task and its assignees are one dependent step chained off it.
 */
export async function loadEventFrame(input: {
	supabase: Db;
	eventId: string;
	opened: Promise<{ data: unknown; error: unknown }>;
	report: FrameReport;
}): Promise<YouAreHereFrame | null> {
	const { supabase, eventId, report } = input;
	if (!UUID.test(eventId)) return null;
	try {
		const [places, owner] = await Promise.all([
			lookUpPlaces(supabase, [{ id: eventId, kind: 'event' }], report),
			input.opened.then(async ({ data }) => {
				const event = isRecord(data) ? data : null;
				const taskId =
					event?.owner_entity_type === 'task' ? text(event.owner_entity_id) : null;
				const projectId = text(event?.project_id);
				if (!taskId || !projectId || !UUID.test(taskId)) return null;
				const [task, assignees] = await Promise.all([
					(supabase as any)
						.from('onto_tasks')
						.select('id, title, state_key, due_at, project_id')
						.eq('id', taskId)
						.eq('project_id', projectId)
						.is('deleted_at', null)
						.maybeSingle(),
					loadAssigneeNames(supabase, { projectId, taskIds: [taskId] }, report)
				]);
				if (task?.error) {
					report('query.frame.event_owner_task', task.error, { eventId, taskId });
				}
				return {
					taskId,
					row: isRecord(task?.data) ? task.data : null,
					assignees: assignees?.get(taskId) ?? null
				};
			})
		]);
		if (!owner) return null;
		const path = pathOf(places.get(eventId.toLowerCase()));
		const last = path[path.length - 1];
		// The resolver names the task only when it is live and in the event's own project.
		if (!last || last.kind !== 'task' || last.id.toLowerCase() !== owner.taskId.toLowerCase()) {
			return null;
		}
		const item = (owner.row ? toItem('task', owner.row) : null) ?? { ...last };
		return {
			path,
			owner_task: { ...item, ...(owner.assignees ? { assignees: owner.assignees } : {}) }
		};
	} catch (error) {
		report('query.frame.event', error, { eventId });
		return null;
	}
}
