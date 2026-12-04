// apps/worker/scripts/link-filer-eval/preview.ts
// Free, read-only: which unplaced items the link filer would ask about in the owner's projects.
//   pnpm exec tsx scripts/link-filer-eval/preview.ts [--owner-project <id>] [--backlog]
import { buildProjectTree, type FilerRow } from '@buildos/shared-agent-ops/ontology/link-filer';
import type { LinkInput } from '@buildos/shared-agent-ops/ontology/link-meaning';
import { selectItemsToFile, type PriorDecision } from '../../src/workers/link-filer/linkFiler';
import { arg, flag, readOnlyDb } from './env';

const COLS = 'id, description, state_key, created_at, updated_at, deleted_at, archived_at';

async function main() {
	const db = readOnlyDb();
	const { data: anchor } = await db
		.from('onto_projects')
		.select('created_by')
		.eq('id', arg('owner-project', '153dea7b-1fc7-4f68-b014-cd2b00c572ec'))
		.single();
	const { data: projects } = await db
		.from('onto_projects')
		.select('id, name, kind')
		.eq('created_by', anchor!.created_by)
		.is('deleted_at', null);
	let total = 0;
	for (const p of projects ?? []) {
		if (p.kind === 'workspace') continue;
		const rows = async (t: string, extra: string) =>
			((await db.from(t).select(`${COLS}, ${extra}`).eq('project_id', p.id)).data ??
				[]) as unknown as FilerRow[];
		const graph = {
			goals: await rows('onto_goals', 'name'),
			milestones: await rows('onto_milestones', 'title'),
			plans: await rows('onto_plans', 'name'),
			tasks: await rows('onto_tasks', 'title'),
			edges: ((
				await db
					.from('onto_edges')
					.select('src_kind, src_id, rel, dst_kind, dst_id')
					.eq('project_id', p.id)
			).data ?? []) as LinkInput[]
		};
		const decisions = ((
			await db
				.from('link_filing_decisions')
				.select('item_kind, item_id, outcome, attempts, updated_at')
				.eq('project_id', p.id)
		).data ?? []) as PriorDecision[];
		const items = selectItemsToFile({
			graph,
			tree: buildProjectTree(graph),
			decisions,
			now: new Date(),
			lookbackDays: flag('backlog') ? null : undefined
		});
		if (items.length === 0) continue;
		total += items.length;
		console.log(`${p.name}: ${items.length}`);
		for (const i of items.slice(0, 4))
			console.log(`   ${i.kind}: ${(i.row.title ?? i.row.name ?? '').slice(0, 70)}`);
	}
	console.log(`TOTAL ${total} items would be asked`);
}
void main();
