// apps/web/scripts/archive-restore-e2e.mjs
//
// Archive and restore for goals, plans and milestones, as the test account, against a running
// web server and the database it points at. Free: no model calls.
//
//   node apps/web/scripts/archive-restore-e2e.mjs --base http://localhost:5180
//
// For each kind: archive it (DELETE {archive:true}), check it left the live reads, shows in
// GET /projects/[id]/archived, is skipped by the linked list, then POST /restore and check it
// is back with its link. Also checks a plain delete is not listed as archived. Cleans up.
import { createAdmin, dropQueuedJobs, readWebEnv, signInTestAccount } from './lib/test-accounts.mjs';

const env = readWebEnv();
const args = process.argv.slice(2);
const base = args.includes('--base') ? args[args.indexOf('--base') + 1] : 'http://localhost:5180';
const admin = createAdmin(env);
const PREFIX = 'ARE · ';
const startedAt = new Date().toISOString();
const owner = await signInTestAccount({ which: 'main', base, env, admin });
let failures = 0;
const check = (label, ok, detail = '') => {
	if (!ok) failures += 1;
	console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` (${detail})` : ''}`);
};

async function cleanup() {
	const { data } = await admin.from('onto_projects').select('id').like('name', `${PREFIX}%`).eq('created_by', owner.actorId);
	const ids = (data ?? []).map((r) => r.id);
	if (!ids.length) return;
	await admin.from('onto_edges').delete().in('project_id', ids);
	for (const t of ['onto_tasks', 'onto_goals', 'onto_plans', 'onto_milestones'])
		await admin.from(t).delete().in('project_id', ids);
	await admin.from('onto_projects').delete().in('id', ids);
}
await cleanup();

const { data: proj } = await admin.from('onto_projects').insert({ name: `${PREFIX}Archive check`, type_key: 'project.base', created_by: owner.actorId }).select('id').single();
const projectId = proj.id;
await admin.from('onto_project_members').upsert({ project_id: projectId, actor_id: owner.actorId, role_key: 'owner', access: 'admin' }, { onConflict: 'project_id,actor_id' });
const by = { project_id: projectId, created_by: owner.actorId };
const one = async (table, row) => (await admin.from(table).insert({ ...by, ...row }).select('id').single()).data.id;
const goal = await one('onto_goals', { name: 'Archived goal', state_key: 'active' });
const plan = await one('onto_plans', { name: 'Archived plan', type_key: 'plan.default', state_key: 'active' });
const milestone = await one('onto_milestones', { title: 'Archived milestone', due_at: new Date().toISOString() });
const task = await one('onto_tasks', { title: 'Task that stays', state_key: 'todo', type_key: 'task.default' });
const doomed = await one('onto_goals', { name: 'Plain deleted goal', state_key: 'active' });
await admin.from('onto_edges').insert([
	{ project_id: projectId, src_kind: 'goal', src_id: goal, rel: 'has_task', dst_kind: 'task', dst_id: task },
	{ project_id: projectId, src_kind: 'plan', src_id: plan, rel: 'has_task', dst_kind: 'task', dst_id: task },
	{ project_id: projectId, src_kind: 'milestone', src_id: milestone, rel: 'has_task', dst_kind: 'task', dst_id: task }
]);
await dropQueuedJobs(admin, owner.userId, startedAt);

const linkedToTask = async () => {
	const r = await owner.call('GET', `/api/onto/edges/linked?sourceId=${task}&sourceKind=task&projectId=${projectId}&includeAvailable=false`);
	const l = r?.data?.linkedEntities ?? {};
	return new Set([...(l.goals ?? []), ...(l.plans ?? []), ...(l.milestones ?? [])].map((e) => e.id));
};

try {
	check('task starts linked to goal, plan and milestone', (await linkedToTask()).size === 3);
	for (const [kind, id] of [['goal', goal], ['plan', plan], ['milestone', milestone]]) {
		const res = await owner.call('DELETE', `/api/onto/${kind}s/${id}`, { archive: true });
		check(`${kind}: archive call succeeds`, res?.status === 200, JSON.stringify(res).slice(0, 160));
		const { data: row } = await admin.from(`onto_${kind}s`).select('deleted_at, archived_at').eq('id', id).single();
		check(`${kind}: both deleted_at and archived_at set`, Boolean(row?.deleted_at && row?.archived_at));
		const again = await owner.call('DELETE', `/api/onto/${kind}s/${id}`, { archive: true });
		check(`${kind}: archiving twice is refused`, again?.status === 404);
	}
	check('linked list skips the archived three', (await linkedToTask()).size === 0);
	await owner.call('DELETE', `/api/onto/goals/${doomed}`);
	const archived = await owner.call('GET', `/api/onto/projects/${projectId}/archived`);
	const listed = new Set((archived?.data?.items ?? []).map((i) => i.id));
	check('Archived list shows goal, plan, milestone', [goal, plan, milestone].every((x) => listed.has(x)), JSON.stringify(archived).slice(0, 200));
	check('Archived list leaves out a plain delete', !listed.has(doomed));
	for (const [kind, id] of [['goal', goal], ['plan', plan], ['milestone', milestone]]) {
		const res = await owner.call('POST', `/api/onto/${kind}s/${id}/restore`);
		check(`${kind}: restore succeeds`, res?.status === 200, JSON.stringify(res).slice(0, 160));
		const { data: row } = await admin.from(`onto_${kind}s`).select('deleted_at, archived_at').eq('id', id).single();
		check(`${kind}: back to live`, !row?.deleted_at && !row?.archived_at);
	}
	check('task is linked to all three again', (await linkedToTask()).size === 3);
	const after = await owner.call('GET', `/api/onto/projects/${projectId}/archived`);
	check('Archived list is empty after restore', (after?.data?.items ?? []).length === 0);
} catch (error) {
	failures += 1;
	console.log(`STOPPED: ${error.message}`);
} finally {
	await cleanup();
	console.log(failures ? `${failures} FAILED` : 'ALL PASS');
}
