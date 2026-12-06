import type { SupabaseClient } from '@supabase/supabase-js';
import { interpretLink, type LinkInput } from '$lib/services/ontology/link-meaning';

export type ItemKind = 'task' | 'plan' | 'milestone';
export type HomeKind = 'goal' | 'milestone' | 'plan';
type Ref = { kind: HomeKind; id: string };

export const HOME_KINDS = new Set<HomeKind>(['goal', 'milestone', 'plan']);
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

export async function homePath(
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

export async function loadDecision(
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

export async function describeFiling(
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
