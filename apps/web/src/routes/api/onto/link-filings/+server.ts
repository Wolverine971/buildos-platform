// apps/web/src/routes/api/onto/link-filings/+server.ts
/**
 * "Where this sits" for a task, plan or milestone: its path up the project tree, and what the
 * link filer did with it (filed it here, or suggested homes).
 *
 * GET  ?projectId&kind&id
 *   -> { path: [{ kind, id, title }] (top first),
 *        filing: null | { decisionId, outcome: 'filed' | 'suggested', filedUnder?, suggestions? },
 *        siblings: null | { total, items: [{ kind, id, title, done }] }  (same kind, same home),
 *        timeline: null | { goal, stops: [{ id, title, dueAt, done, here }] }  (goal's milestones by date) }
 * POST { projectId, kind, id, action: 'undo' | 'accept' | 'dismiss', target?: { kind, id } }
 *   undo:    removes exactly the links the filer wrote (if still there); the item is never filed again
 *   accept:  files the item under one of its suggested homes (only while it still has no home)
 *   dismiss: leave it loose; never asked again
 *
 * Reads use the person's client (RLS). link_filing_decisions is written by the service role
 * only, after the write-access check here.
 */
import type { RequestHandler } from './$types';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ApiResponse } from '$lib/utils/api-response';
import { isValidUUID } from '$lib/utils/operations/validation-utils';
import { interpretLink, type LinkInput } from '$lib/services/ontology/link-meaning';
import { autoOrganizeConnections } from '$lib/services/ontology/auto-organizer.service';
import { createAdminSupabaseClient } from '$lib/supabase/admin';

type ItemKind = 'task' | 'plan' | 'milestone';
type HomeKind = 'goal' | 'milestone' | 'plan';
type Ref = { kind: HomeKind; id: string };

const ITEM_KINDS = new Set<ItemKind>(['task', 'plan', 'milestone']);
const HOME_KINDS = new Set<HomeKind>(['goal', 'milestone', 'plan']);
const HOME_TABLES: Record<HomeKind, { table: string; titleColumn: 'name' | 'title' }> = {
	goal: { table: 'onto_goals', titleColumn: 'name' },
	milestone: { table: 'onto_milestones', titleColumn: 'title' },
	plan: { table: 'onto_plans', titleColumn: 'name' }
};

type Decision = {
	id: string;
	item_kind: string;
	item_id: string;
	outcome: 'filed' | 'suggested' | 'left' | 'undone';
	target_kind: string | null;
	target_id: string | null;
	suggestions: Array<{ kind: string; id: string; p?: number }>;
	edges_written: Array<{ id: string }>;
};

async function checkAccess(
	supabase: SupabaseClient,
	projectId: string,
	access: 'read' | 'write'
): Promise<boolean> {
	const { data, error } = await supabase.rpc('current_actor_has_project_member_access', {
		p_project_id: projectId,
		p_required_access: access
	});
	return !error && data === true;
}

function parseItem(input: { projectId?: unknown; kind?: unknown; id?: unknown }) {
	const { projectId, kind, id } = input;
	if (typeof projectId !== 'string' || typeof id !== 'string' || typeof kind !== 'string')
		return null;
	if (!isValidUUID(projectId) || !isValidUUID(id) || !ITEM_KINDS.has(kind as ItemKind))
		return null;
	return { projectId, kind: kind as ItemKind, id };
}

/** Live titles for a set of homes; deleted or missing homes are left out. */
async function homeTitles(supabase: SupabaseClient, refs: Ref[]): Promise<Map<string, string>> {
	const titles = new Map<string, string>();
	for (const kind of HOME_KINDS) {
		const ids = [...new Set(refs.filter((ref) => ref.kind === kind).map((ref) => ref.id))];
		if (ids.length === 0) continue;
		const { table, titleColumn } = HOME_TABLES[kind];
		const { data } = await supabase
			.from(table)
			.select(`id, ${titleColumn}`)
			.in('id', ids)
			.is('deleted_at', null);
		for (const row of (data ?? []) as unknown as Array<Record<string, string>>) {
			titles.set(row.id!, row[titleColumn] || 'Untitled');
		}
	}
	return titles;
}

type Tree = {
	parentOf: Map<string, Ref[]>;
	childrenOf: Map<string, Array<{ kind: string; id: string }>>;
	aimsOf: Map<string, string[]>;
	titles: Map<string, string>;
};

/** The project's home links (both directions) and "aims at" links, with live home titles. */
async function loadTree(supabase: SupabaseClient, projectId: string): Promise<Tree> {
	const { data: edges } = await supabase
		.from('onto_edges')
		.select('src_kind, src_id, rel, dst_kind, dst_id')
		.eq('project_id', projectId);
	const parentOf = new Map<string, Ref[]>();
	const childrenOf = new Map<string, Array<{ kind: string; id: string }>>();
	const aimsOf = new Map<string, string[]>();
	for (const edge of (edges ?? []) as LinkInput[]) {
		const link = interpretLink(edge);
		if (link.meaning === 'aims_at_milestone') {
			const key = `${link.work.kind}:${link.work.id}`;
			aimsOf.set(key, [...(aimsOf.get(key) ?? []), link.milestone.id]);
			continue;
		}
		if (link.meaning !== 'home' || !HOME_KINDS.has(link.parent.kind as HomeKind)) continue;
		const childKey = `${link.child.kind}:${link.child.id}`;
		parentOf.set(childKey, [
			...(parentOf.get(childKey) ?? []),
			{ kind: link.parent.kind as HomeKind, id: link.parent.id }
		]);
		const parentKey = `${link.parent.kind}:${link.parent.id}`;
		childrenOf.set(parentKey, [...(childrenOf.get(parentKey) ?? []), link.child]);
	}
	const titles = await homeTitles(supabase, [...parentOf.values()].flat());
	return { parentOf, childrenOf, aimsOf, titles };
}

/** The item's homes, nearest first, following home links up (cycle-safe, live homes only). */
function pathIn(tree: Tree, item: { kind: string; id: string }): Array<Ref & { title: string }> {
	const path: Array<Ref & { title: string }> = [];
	const seen = new Set<string>([`${item.kind}:${item.id}`]);
	let current: { kind: string; id: string } = item;
	for (let depth = 0; depth < 6; depth += 1) {
		const parent = (tree.parentOf.get(`${current.kind}:${current.id}`) ?? []).find(
			(ref) => tree.titles.has(ref.id) && !seen.has(`${ref.kind}:${ref.id}`)
		);
		if (!parent) break;
		seen.add(`${parent.kind}:${parent.id}`);
		path.push({ ...parent, title: tree.titles.get(parent.id)! });
		current = parent;
	}
	return path;
}

async function homePath(
	supabase: SupabaseClient,
	projectId: string,
	item: { kind: ItemKind; id: string }
): Promise<Array<Ref & { title: string }>> {
	return pathIn(await loadTree(supabase, projectId), item);
}

const ITEM_TABLES: Record<ItemKind, { table: string; titleColumn: 'name' | 'title' }> = {
	task: { table: 'onto_tasks', titleColumn: 'title' },
	plan: { table: 'onto_plans', titleColumn: 'name' },
	milestone: { table: 'onto_milestones', titleColumn: 'title' }
};
const CLOSED_STATES = new Set([
	'done',
	'completed',
	'abandoned',
	'cancelled',
	'archived',
	'missed'
]);
const SIBLINGS_SHOWN = 12;

type Sibling = { kind: ItemKind; id: string; title: string; done: boolean };

/** Other items of the same kind in the item's nearest home: open ones first. */
async function siblingsIn(
	supabase: SupabaseClient,
	tree: Tree,
	item: { kind: ItemKind; id: string },
	home: Ref | undefined
): Promise<{ total: number; items: Sibling[] } | null> {
	if (!home) return null;
	const ids = (tree.childrenOf.get(`${home.kind}:${home.id}`) ?? [])
		.filter((child) => child.kind === item.kind && child.id !== item.id)
		.map((child) => child.id);
	if (ids.length === 0) return { total: 0, items: [] };
	const { table, titleColumn } = ITEM_TABLES[item.kind];
	const { data } = await supabase
		.from(table)
		.select(`id, ${titleColumn}, state_key, created_at`)
		.in('id', [...new Set(ids)])
		.is('deleted_at', null);
	const rows = ((data ?? []) as unknown as Array<Record<string, string | null>>).map((row) => ({
		kind: item.kind,
		id: row.id!,
		title: row[titleColumn] || 'Untitled',
		done: CLOSED_STATES.has(row.state_key ?? ''),
		createdAt: row.created_at ?? ''
	}));
	rows.sort((a, b) => Number(a.done) - Number(b.done) || a.createdAt.localeCompare(b.createdAt));
	return {
		total: rows.length,
		items: rows.slice(0, SIBLINGS_SHOWN).map(({ createdAt: _createdAt, ...rest }) => rest)
	};
}

type TimelineStop = {
	id: string;
	title: string;
	dueAt: string | null;
	done: boolean;
	here: boolean;
};

/**
 * The top goal's milestones in date order, with "here" on the milestone this item is, sits
 * under, or aims at. Null when the item has no goal above it or the goal has no milestones.
 */
async function timelineFor(
	supabase: SupabaseClient,
	tree: Tree,
	item: { kind: ItemKind; id: string },
	path: Array<Ref & { title: string }>
): Promise<{ goal: Ref & { title: string }; stops: TimelineStop[] } | null> {
	const goal = path.find((step) => step.kind === 'goal');
	if (!goal) return null;
	const milestoneIds = (tree.childrenOf.get(`goal:${goal.id}`) ?? [])
		.filter((child) => child.kind === 'milestone')
		.map((child) => child.id);
	if (milestoneIds.length === 0) return null;
	const { data } = await supabase
		.from('onto_milestones')
		.select('id, title, due_at, state_key')
		.in('id', [...new Set(milestoneIds)])
		.is('deleted_at', null);
	const hereIds = new Set<string>([
		...path.filter((step) => step.kind === 'milestone').map((step) => step.id),
		...(tree.aimsOf.get(`${item.kind}:${item.id}`) ?? []),
		...(item.kind === 'milestone' ? [item.id] : [])
	]);
	const stops = (
		(data ?? []) as Array<{
			id: string;
			title: string;
			due_at: string | null;
			state_key: string | null;
		}>
	)
		.map((row) => ({
			id: row.id,
			title: row.title || 'Untitled',
			dueAt: row.due_at,
			done: CLOSED_STATES.has(row.state_key ?? ''),
			here: hereIds.has(row.id)
		}))
		.sort((a, b) => {
			if (a.dueAt && b.dueAt) return a.dueAt.localeCompare(b.dueAt);
			return a.dueAt ? -1 : b.dueAt ? 1 : a.title.localeCompare(b.title);
		});
	return stops.length > 0 ? { goal, stops } : null;
}

async function loadDecision(
	client: SupabaseClient,
	item: { kind: ItemKind; id: string }
): Promise<Decision | null> {
	const { data } = await client
		.from('link_filing_decisions')
		.select(
			'id, item_kind, item_id, outcome, target_kind, target_id, suggestions, edges_written'
		)
		.eq('item_kind', item.kind)
		.eq('item_id', item.id)
		.maybeSingle();
	return (data as Decision | null) ?? null;
}

async function describe(
	supabase: SupabaseClient,
	projectId: string,
	item: { kind: ItemKind; id: string }
) {
	const [tree, decision] = await Promise.all([
		loadTree(supabase, projectId),
		loadDecision(supabase, item)
	]);
	const nearestFirst = pathIn(tree, item);
	const path = [...nearestFirst].reverse();
	const [siblings, timeline] = await Promise.all([
		// A milestone's siblings are the goal's other milestones: the date line shows them.
		item.kind === 'milestone' ? null : siblingsIn(supabase, tree, item, nearestFirst[0]),
		timelineFor(supabase, tree, item, nearestFirst)
	]);
	let filing: Record<string, unknown> | null = null;
	if (
		decision?.outcome === 'filed' &&
		decision.target_id &&
		nearestFirst[0]?.id === decision.target_id
	) {
		// Only while the item still sits where the filer put it.
		filing = {
			decisionId: decision.id,
			outcome: 'filed',
			filedUnder: {
				kind: nearestFirst[0].kind,
				id: nearestFirst[0].id,
				title: nearestFirst[0].title
			}
		};
	} else if (decision?.outcome === 'suggested' && nearestFirst.length === 0) {
		const refs = (decision.suggestions ?? []).filter((s): s is Ref =>
			HOME_KINDS.has(s.kind as HomeKind)
		);
		const titles = await homeTitles(supabase, refs);
		const suggestions = refs
			.filter((ref) => titles.has(ref.id))
			.map((ref) => ({ kind: ref.kind, id: ref.id, title: titles.get(ref.id)! }));
		if (suggestions.length > 0)
			filing = { decisionId: decision.id, outcome: 'suggested', suggestions };
	}
	return { path, filing, siblings, timeline };
}

export const GET: RequestHandler = async ({ url, locals }) => {
	try {
		const { user } = await locals.safeGetSession();
		if (!user) return ApiResponse.unauthorized('Authentication required');
		const item = parseItem({
			projectId: url.searchParams.get('projectId'),
			kind: url.searchParams.get('kind'),
			id: url.searchParams.get('id')
		});
		if (!item)
			return ApiResponse.badRequest(
				'projectId, kind (task, plan, milestone) and id are required'
			);
		if (!(await checkAccess(locals.supabase, item.projectId, 'read')))
			return ApiResponse.forbidden('You do not have access to this project');
		return ApiResponse.success(await describe(locals.supabase, item.projectId, item));
	} catch (error) {
		return ApiResponse.internalError(error, 'Could not load where this sits');
	}
};

export const POST: RequestHandler = async ({ request, locals }) => {
	try {
		const { user } = await locals.safeGetSession();
		if (!user) return ApiResponse.unauthorized('Authentication required');
		const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
		const item = parseItem(body ?? {});
		const action = body?.action;
		if (!item || (action !== 'undo' && action !== 'accept' && action !== 'dismiss'))
			return ApiResponse.badRequest(
				'projectId, kind, id and action (undo, accept, dismiss) are required'
			);
		const supabase = locals.supabase;
		if (!(await checkAccess(supabase, item.projectId, 'write')))
			return ApiResponse.forbidden('You cannot change this project');

		const admin = createAdminSupabaseClient() as unknown as SupabaseClient;
		const decision = await loadDecision(admin, item);
		if (!decision) return ApiResponse.notFound('Filing');
		const settle = async (fields: Record<string, unknown>) => {
			const { error } = await admin
				.from('link_filing_decisions')
				.update({ ...fields, updated_at: new Date().toISOString() })
				.eq('id', decision.id);
			if (error) throw new Error(`Could not save: ${error.message}`);
		};

		if (action === 'undo') {
			if (decision.outcome !== 'filed')
				return ApiResponse.conflict('This item was not filed');
			// Exactly the links the filer wrote, and only those still there.
			const ids = (decision.edges_written ?? [])
				.map((edge) => edge?.id)
				.filter((id): id is string => typeof id === 'string' && isValidUUID(id));
			if (ids.length > 0) {
				const { error } = await supabase
					.from('onto_edges')
					.delete()
					.in('id', ids)
					.eq('project_id', item.projectId);
				if (error) return ApiResponse.internalError(error, 'Could not undo the filing');
			}
			await settle({ outcome: 'undone' });
		} else if (action === 'dismiss') {
			if (decision.outcome !== 'suggested')
				return ApiResponse.conflict('There is no suggestion to dismiss');
			await settle({ outcome: 'undone', suggestions: [] });
		} else {
			const target = body?.target as { kind?: unknown; id?: unknown } | undefined;
			const suggested = (decision.suggestions ?? []).find(
				(s) => s.kind === target?.kind && s.id === target?.id
			);
			if (
				decision.outcome !== 'suggested' ||
				!suggested ||
				!HOME_KINDS.has(suggested.kind as HomeKind)
			)
				return ApiResponse.badRequest('Pick one of the suggested homes');
			if ((await homePath(supabase, item.projectId, item)).length > 0)
				return ApiResponse.conflict('This item already has a home');
			await autoOrganizeConnections({
				supabase: supabase as never,
				projectId: item.projectId,
				entity: { kind: item.kind, id: item.id },
				connections: [
					{ kind: suggested.kind as HomeKind, id: suggested.id, intent: 'containment' }
				],
				options: { mode: 'merge' }
			});
			// Keep the exact link written, so Undo can take back this filing too.
			const { data: edges } = await supabase
				.from('onto_edges')
				.select('id, src_kind, src_id, rel, dst_kind, dst_id')
				.eq('project_id', item.projectId)
				.or(`src_id.eq.${item.id},dst_id.eq.${item.id}`);
			const written = ((edges ?? []) as Array<LinkInput & { id: string }>).filter((edge) => {
				const link = interpretLink(edge);
				return (
					link.meaning === 'home' &&
					link.child.id === item.id &&
					link.parent.id === suggested.id
				);
			});
			await settle({
				outcome: 'filed',
				target_kind: suggested.kind,
				target_id: suggested.id,
				suggestions: [],
				edges_written: written
			});
		}
		return ApiResponse.success(await describe(supabase, item.projectId, item));
	} catch (error) {
		return ApiResponse.internalError(error, 'Could not change where this sits');
	}
};
