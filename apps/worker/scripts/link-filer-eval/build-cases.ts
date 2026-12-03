// apps/worker/scripts/link-filer-eval/build-cases.ts
// Free, read-only: build link filer eval cases from real project data.
//
//   pnpm --filter @buildos/worker exec tsx scripts/link-filer-eval/build-cases.ts \
//     [--owner-project <project id whose owner's projects to use>] [--max-per-project 40]
//
// Cases:
// - hidden:          an item that already has a home; hide the home (and its aims) and keep only
//                    homes that existed when the item was made. Right answer: its real home
//                    (lenient: an ancestor of it also counts).
// - branch_removed:  a filed task with its whole top-level branch removed. Right answer: none
//                    (approximate: something else might also fit).
// - workspace:       a Workspace (loose by design) task asked against a real project. Right
//                    answer: none.
// Sources: the owner's own projects (default: DJ's, via The Cadre) and the public example
// projects, reported separately. No other users' data is read. Output (titles included) goes to
// docs/research/jev-link-filer-2026-12/out/, which is gitignored.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	buildLinkFilerRequests,
	buildProjectTree,
	homesForItem,
	rowTitle,
	type FilerGraph,
	type FilerItem,
	type FilerItemKind,
	type FilerRow,
	type LinkFilerRequest,
	type ProjectTree
} from '@buildos/shared-agent-ops/ontology/link-filer';
import type { LinkInput } from '@buildos/shared-agent-ops/ontology/link-meaning';
import { interpretLink } from '@buildos/shared-agent-ops/ontology/link-meaning';
import { arg, ensureOutDir, readOnlyDb } from './env';

const THE_CADRE = '153dea7b-1fc7-4f68-b014-cd2b00c572ec';
const FIVE_MINUTES = 5 * 60 * 1000;

export type EvalCase = {
	id: string;
	type: 'hidden' | 'branch_removed' | 'workspace';
	source: 'owner' | 'example';
	projectId: string;
	itemKind: FilerItemKind;
	itemId: string;
	candidateCount: number;
	expectedHomeId: string | null;
	/** Ancestors of the true home: right but less specific. */
	acceptableHomeIds: string[];
	/** Milestones the task really aims at (hidden from the request). */
	expectedAimIds: string[];
	request: LinkFilerRequest;
};

type ProjectRow = {
	id: string;
	name: string;
	description: string | null;
	kind: string | null;
	is_public: boolean;
};

const ROW_COLUMNS = 'id, description, state_key, created_at, updated_at, deleted_at, archived_at';

async function loadGraph(
	db: ReturnType<typeof readOnlyDb>,
	projectId: string
): Promise<FilerGraph> {
	const rows = async (table: string, extra: string): Promise<FilerRow[]> => {
		const { data, error } = await db
			.from(table)
			.select(`${ROW_COLUMNS}, ${extra}`)
			.eq('project_id', projectId);
		if (error) throw new Error(`${table}: ${error.message}`);
		return (data ?? []) as unknown as FilerRow[];
	};
	const [goals, milestones, plans, tasks, edgeResult] = await Promise.all([
		rows('onto_goals', 'name, target_date'),
		rows('onto_milestones', 'title, due_at'),
		rows('onto_plans', 'name'),
		rows('onto_tasks', 'title'),
		db
			.from('onto_edges')
			.select('src_kind, src_id, rel, dst_kind, dst_id')
			.eq('project_id', projectId)
	]);
	if (edgeResult.error) throw new Error(`onto_edges: ${edgeResult.error.message}`);
	return { goals, milestones, plans, tasks, edges: (edgeResult.data ?? []) as LinkInput[] };
}

function ancestors(tree: ProjectTree, homeId: string): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	let current = tree.homeOf.get(homeId);
	while (current && !seen.has(current.id)) {
		seen.add(current.id);
		out.push(current.id);
		current = tree.homeOf.get(current.id);
	}
	return out;
}

function toItem(kind: FilerItemKind, row: FilerRow): FilerItem {
	return {
		key: 'i1',
		kind,
		id: row.id,
		title: rowTitle(row),
		description: (row.description ?? '').trim(),
		createdAt: row.created_at ?? null
	};
}

function oneRequest(
	project: ProjectRow,
	tree: ProjectTree,
	item: FilerItem
): LinkFilerRequest | null {
	const [request] = buildLinkFilerRequests({ project, tree, items: [item] });
	return request && request.items.length === 1 ? request : null;
}

async function main() {
	const db = readOnlyDb();
	const maxPerProject = Number(arg('max-per-project', '40'));
	const ownerProject = arg('owner-project', THE_CADRE);

	const { data: anchor, error: anchorError } = await db
		.from('onto_projects')
		.select('created_by')
		.eq('id', ownerProject)
		.single();
	if (anchorError || !anchor) throw new Error(`owner project: ${anchorError?.message}`);

	const { data: projectRows, error: projectError } = await db
		.from('onto_projects')
		.select('id, name, description, kind, is_public, created_by')
		.is('deleted_at', null)
		.or(`created_by.eq.${anchor.created_by},is_public.eq.true`);
	if (projectError) throw new Error(projectError.message);
	const projects = (projectRows ?? []) as Array<ProjectRow & { created_by: string }>;

	const cases: EvalCase[] = [];
	const workspaceTasks: FilerRow[] = [];
	const realProjects: Array<{ project: ProjectRow; graph: FilerGraph }> = [];

	for (const project of projects) {
		const graph = await loadGraph(db, project.id);
		if (project.kind === 'workspace') {
			workspaceTasks.push(...graph.tasks.filter((task) => !task.deleted_at));
			continue;
		}
		realProjects.push({ project, graph });
		const source: EvalCase['source'] = project.is_public ? 'example' : 'owner';
		const full = buildProjectTree(graph);
		const kinds: Array<[FilerItemKind, readonly FilerRow[]]> = [
			['task', graph.tasks],
			['plan', graph.plans],
			['milestone', graph.milestones]
		];
		let perProject = 0;
		for (const [kind, rows] of kinds) {
			for (const row of rows) {
				if (perProject >= maxPerProject) break;
				if (row.deleted_at) continue;
				const home = full.homeOf.get(row.id);
				if (!home) continue;
				const asOf = row.created_at
					? new Date(Date.parse(row.created_at) + FIVE_MINUTES).toISOString()
					: undefined;
				const hides = (edge: LinkInput) => {
					const link = interpretLink(edge);
					return (
						(link.meaning === 'home' && link.child.id === row.id) ||
						(link.meaning === 'aims_at_milestone' && link.work.id === row.id)
					);
				};
				const tree = buildProjectTree(graph, {
					asOf,
					excludeIds: new Set([row.id]),
					excludeEdge: hides
				});
				const item = toItem(kind, row);
				const candidates = homesForItem(tree, item);
				if (candidates.length < 2 || !candidates.some((c) => c.id === home.id)) continue;
				const request = oneRequest(project, tree, item);
				if (!request) continue;
				cases.push({
					id: `hidden:${row.id}`,
					type: 'hidden',
					source,
					projectId: project.id,
					itemKind: kind,
					itemId: row.id,
					candidateCount: candidates.length,
					expectedHomeId: home.id,
					acceptableHomeIds: ancestors(full, home.id),
					expectedAimIds: kind === 'task' ? (full.aimsOf.get(row.id) ?? []) : [],
					request
				});
				perProject += 1;

				// Every third filed task: also ask with its whole top-level branch removed.
				if (kind === 'task' && perProject % 3 === 0) {
					const branchRoot = [home.id, ...ancestors(full, home.id)].pop()!;
					const branch = new Set(
						full.homes
							.filter(
								(h) =>
									h.id === branchRoot ||
									ancestors(full, h.id).includes(branchRoot)
							)
							.map((h) => h.id)
					);
					const pruned = buildProjectTree(graph, {
						asOf,
						excludeIds: new Set([row.id, ...branch]),
						excludeEdge: hides
					});
					const remaining = homesForItem(pruned, item);
					const prunedRequest =
						remaining.length >= 2 ? oneRequest(project, pruned, item) : null;
					if (prunedRequest) {
						cases.push({
							id: `branch:${row.id}`,
							type: 'branch_removed',
							source,
							projectId: project.id,
							itemKind: kind,
							itemId: row.id,
							candidateCount: remaining.length,
							expectedHomeId: null,
							acceptableHomeIds: [],
							expectedAimIds: [],
							request: prunedRequest
						});
					}
				}
			}
		}
	}

	// Workspace tasks against the owner's richest real project: they belong nowhere there.
	const host = realProjects
		.filter(({ project }) => !project.is_public)
		.sort((a, b) => b.graph.plans.length - a.graph.plans.length)[0];
	if (host) {
		const tree = buildProjectTree(host.graph);
		for (const task of workspaceTasks.slice(0, 20)) {
			const item = toItem('task', task);
			const request = oneRequest(host.project, tree, item);
			if (!request) continue;
			cases.push({
				id: `workspace:${task.id}`,
				type: 'workspace',
				source: 'owner',
				projectId: host.project.id,
				itemKind: 'task',
				itemId: task.id,
				candidateCount: homesForItem(tree, item).length,
				expectedHomeId: null,
				acceptableHomeIds: [],
				expectedAimIds: [],
				request
			});
		}
	}

	const out = ensureOutDir();
	writeFileSync(join(out, 'cases.json'), JSON.stringify(cases, null, 1));
	const count = (pred: (c: EvalCase) => boolean) => cases.filter(pred).length;
	const bytes = cases.map(
		(c) => JSON.stringify({ state: c.request.state, questions: c.request.questions }).length
	);
	console.log(
		JSON.stringify(
			{
				cases: cases.length,
				hidden: {
					owner: count((c) => c.type === 'hidden' && c.source === 'owner'),
					example: count((c) => c.type === 'hidden' && c.source === 'example')
				},
				branch_removed: count((c) => c.type === 'branch_removed'),
				workspace: count((c) => c.type === 'workspace'),
				byKind: {
					task: count((c) => c.itemKind === 'task'),
					plan: count((c) => c.itemKind === 'plan'),
					milestone: count((c) => c.itemKind === 'milestone')
				},
				projects: {
					owner: realProjects.filter((p) => !p.project.is_public).length,
					example: realProjects.filter((p) => p.project.is_public).length
				},
				requestBytes: {
					mean: Math.round(bytes.reduce((a, b) => a + b, 0) / Math.max(bytes.length, 1)),
					max: Math.max(0, ...bytes)
				},
				file: join(out, 'cases.json')
			},
			null,
			2
		)
	);
}

void main().catch((error) => {
	console.error(error);
	process.exit(1);
});
