// packages/shared-agent-ops/src/ontology/link-filer/candidates.ts
/**
 * Link filer, step 1: turn a project's goals, milestones, plans and tasks into the list of
 * possible homes ("candidates") and the items that need one.
 *
 * Pure: callers load rows (live chat worker, eval harness) and pass them in. Links are read
 * through interpretLink, never by one rel name.
 *
 * Plan: /Users/djwayne/.claude/plans/shimmering-squishing-cerf-of-d05b75e1-1a2c-4d91-9f0c-597b8dd25fe8.md
 */

import { interpretLink, type LinkInput } from '../link-meaning';

export type HomeKind = 'goal' | 'milestone' | 'plan';
export type FilerItemKind = 'task' | 'plan' | 'milestone';

/** The subset of an entity row the filer reads. Goals and plans use `name`, others `title`. */
export type FilerRow = {
	id: string;
	title?: string | null;
	name?: string | null;
	description?: string | null;
	state_key?: string | null;
	due_at?: string | null;
	target_date?: string | null;
	created_at?: string | null;
	updated_at?: string | null;
	deleted_at?: string | null;
	archived_at?: string | null;
};

export type FilerGraph = {
	goals: readonly FilerRow[];
	milestones: readonly FilerRow[];
	plans: readonly FilerRow[];
	tasks: readonly FilerRow[];
	edges: readonly LinkInput[];
};

export type HomeCandidate = {
	/** Short option key sent to the model: g1, m2, p3. */
	key: string;
	kind: HomeKind;
	id: string;
	title: string;
	description: string;
	due: string | null;
	/** Key of this home's own home (plan -> milestone/goal, milestone -> goal). */
	parentKey: string | null;
	/** A few open task titles already in this plan or milestone, so the model sees what it is about. */
	openTaskTitles: string[];
	createdAt: string | null;
	updatedAt: string | null;
};

export type FilerItem = {
	key: string;
	kind: FilerItemKind;
	id: string;
	title: string;
	description: string;
	createdAt: string | null;
	/** For chat-created items: the user's message that led to it. */
	request?: string;
};

export type ProjectTree = {
	homes: HomeCandidate[];
	/** Current home of every entity (child id -> parent), from live links. */
	homeOf: Map<string, { kind: string; id: string }>;
	/** Current aims-at milestone ids of every task. */
	aimsOf: Map<string, string[]>;
};

const CLOSED_STATES = new Set([
	'done',
	'completed',
	'complete',
	'closed',
	'archived',
	'cancelled',
	'canceled',
	'abandoned',
	'achieved',
	'missed'
]);

export function isOpenRow(row: FilerRow): boolean {
	if (row.deleted_at || row.archived_at) return false;
	return !CLOSED_STATES.has(String(row.state_key ?? '').toLowerCase());
}

export function rowTitle(row: FilerRow): string {
	return (row.title ?? row.name ?? '').trim() || 'Untitled';
}

function isLive(row: FilerRow): boolean {
	return !row.deleted_at;
}

function createdBy(row: FilerRow, asOf: string | undefined): boolean {
	if (!asOf || !row.created_at) return true;
	return Date.parse(row.created_at) <= Date.parse(asOf);
}

export type BuildProjectTreeOptions = {
	/** Only homes that existed at this moment count (eval: no later structure leaks in). */
	asOf?: string;
	/** Entities to treat as not existing (eval: the item being filed and its hidden links). */
	excludeIds?: ReadonlySet<string>;
	/** Links to ignore (eval: the hidden true home). */
	excludeEdge?: (edge: LinkInput) => boolean;
	/** Open task titles shown per plan / milestone. */
	siblingTitles?: number;
};

export function buildProjectTree(
	graph: FilerGraph,
	options: BuildProjectTreeOptions = {}
): ProjectTree {
	const exclude = options.excludeIds ?? new Set<string>();
	const siblingCount = options.siblingTitles ?? 3;
	const liveIds = new Set<string>();
	for (const row of [...graph.goals, ...graph.milestones, ...graph.plans, ...graph.tasks]) {
		if (isLive(row) && !exclude.has(row.id)) liveIds.add(row.id);
	}

	const homeOf = new Map<string, { kind: string; id: string }>();
	const aimsOf = new Map<string, string[]>();
	for (const edge of graph.edges) {
		if (options.excludeEdge?.(edge)) continue;
		const link = interpretLink(edge);
		if (link.meaning === 'home') {
			if (!liveIds.has(link.parent.id) || !liveIds.has(link.child.id)) continue;
			if (!homeOf.has(link.child.id)) homeOf.set(link.child.id, link.parent);
		} else if (link.meaning === 'aims_at_milestone' && link.work.kind === 'task') {
			if (!liveIds.has(link.milestone.id) || !liveIds.has(link.work.id)) continue;
			aimsOf.set(link.work.id, [...(aimsOf.get(link.work.id) ?? []), link.milestone.id]);
		}
	}

	const homeRows: Array<{ kind: HomeKind; row: FilerRow }> = [
		...graph.goals.map((row) => ({ kind: 'goal' as const, row })),
		...graph.milestones.map((row) => ({ kind: 'milestone' as const, row })),
		...graph.plans.map((row) => ({ kind: 'plan' as const, row }))
	].filter(({ row }) => isOpenRow(row) && !exclude.has(row.id) && createdBy(row, options.asOf));

	const counters: Record<HomeKind, number> = { goal: 0, milestone: 0, plan: 0 };
	const prefix: Record<HomeKind, string> = { goal: 'g', milestone: 'm', plan: 'p' };
	const keyById = new Map<string, string>();
	for (const { kind, row } of homeRows) {
		counters[kind] += 1;
		keyById.set(row.id, `${prefix[kind]}${counters[kind]}`);
	}

	const openTasksByHome = new Map<string, FilerRow[]>();
	for (const task of graph.tasks) {
		if (!isOpenRow(task) || exclude.has(task.id) || !createdBy(task, options.asOf)) continue;
		const home = homeOf.get(task.id);
		if (!home) continue;
		openTasksByHome.set(home.id, [...(openTasksByHome.get(home.id) ?? []), task]);
	}

	const homes: HomeCandidate[] = homeRows.map(({ kind, row }) => {
		const parent = homeOf.get(row.id);
		const siblings = (openTasksByHome.get(row.id) ?? [])
			.slice()
			.sort((a, b) => Date.parse(b.created_at ?? '') - Date.parse(a.created_at ?? ''))
			.slice(0, siblingCount)
			.map(rowTitle);
		return {
			key: keyById.get(row.id)!,
			kind,
			id: row.id,
			title: rowTitle(row),
			description: (row.description ?? '').trim(),
			due:
				kind === 'milestone'
					? (row.due_at ?? null)
					: kind === 'goal'
						? (row.target_date ?? null)
						: null,
			parentKey: parent ? (keyById.get(parent.id) ?? null) : null,
			openTaskTitles: siblings,
			createdAt: row.created_at ?? null,
			updatedAt: row.updated_at ?? null
		};
	});

	return { homes, homeOf, aimsOf };
}

/** Which kinds of home an item may have (the filer's v1 scope). */
export const FILER_HOME_KINDS: Record<FilerItemKind, readonly HomeKind[]> = {
	task: ['plan', 'milestone', 'goal'],
	plan: ['milestone', 'goal'],
	milestone: ['goal']
};

/** Candidate homes for one item: right kinds, never itself or its own descendants. */
export function homesForItem(
	tree: ProjectTree,
	item: Pick<FilerItem, 'kind' | 'id'>
): HomeCandidate[] {
	const allowed = new Set<HomeKind>(FILER_HOME_KINDS[item.kind]);
	const byKey = new Map(tree.homes.map((home) => [home.key, home]));
	const underItem = (home: HomeCandidate): boolean => {
		const seen = new Set<string>();
		let current: HomeCandidate | undefined = home;
		while (current && !seen.has(current.key)) {
			if (current.id === item.id) return true;
			seen.add(current.key);
			current = current.parentKey ? byKey.get(current.parentKey) : undefined;
		}
		return false;
	};
	return tree.homes.filter((home) => allowed.has(home.kind) && !underItem(home));
}
