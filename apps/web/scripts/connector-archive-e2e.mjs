// apps/web/scripts/connector-archive-e2e.mjs
//
// Archive and restore through the BuildOS connector (the MCP server outside AI tools use),
// end to end with two people, against a running web server and the database it points at.
// Free: no model calls, and no real Google calls (fake event ids; queued calendar jobs dropped).
//
//   node apps/web/scripts/connector-archive-e2e.mjs --base http://localhost:5180
//
// Main owns a project shared with Second. Main makes a connector key limited to that project
// (a teammate's key needs the owner's go-ahead to write) and, through MCP tools/call:
//   - archives a task with three calendar events (Main's upcoming, Second's upcoming, a past
//     one) and checks each event follows "whoever created it owns it", then restores it;
//   - archives and restores a goal, a plan and a milestone, checking both columns move
//     together and that list with archived: true finds them.
// Revokes the key and cleans up.
import { createAdmin, readWebEnv, signInTestAccount } from './lib/test-accounts.mjs';

const env = readWebEnv();
const args = process.argv.slice(2);
const base = args.includes('--base') ? args[args.indexOf('--base') + 1] : 'http://localhost:5180';
const admin = createAdmin(env);
const PREFIX = 'CAE · ';
const startedAt = new Date().toISOString();
const main = await signInTestAccount({ which: 'main', base, env, admin });
const second = await signInTestAccount({ which: 'second', base, env, admin });
let failures = 0;
const check = (label, ok, detail = '') => {
	if (!ok) failures += 1;
	console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail && !ok ? ` (${detail})` : ''}`);
};

async function dropJobs() {
	for (const person of [main, second])
		await admin
			.from('queue_jobs')
			.delete()
			.eq('user_id', person.userId)
			.eq('job_type', 'sync_calendar')
			.gte('created_at', startedAt);
}
async function cleanup() {
	await dropJobs();
	const { data } = await admin
		.from('onto_projects')
		.select('id')
		.like('name', `${PREFIX}%`)
		.eq('created_by', main.actorId);
	const ids = (data ?? []).map((r) => r.id);
	if (!ids.length) return;
	const { data: events } = await admin.from('onto_events').select('id').in('project_id', ids);
	const eventIds = (events ?? []).map((e) => e.id);
	if (eventIds.length) await admin.from('onto_event_sync').delete().in('event_id', eventIds);
	await admin.from('onto_events').delete().in('project_id', ids);
	await admin.from('onto_edges').delete().in('project_id', ids);
	for (const table of ['onto_tasks', 'onto_goals', 'onto_plans', 'onto_milestones'])
		await admin.from(table).delete().in('project_id', ids);
	await admin.from('onto_project_members').delete().in('project_id', ids);
	await admin.from('onto_projects').delete().in('id', ids);
}
await cleanup();

const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString();
const { data: proj, error: projError } = await admin
	.from('onto_projects')
	.insert({
		name: `${PREFIX}Connector archive`,
		type_key: 'project.base',
		created_by: main.actorId
	})
	.select('id')
	.single();
if (projError) throw new Error(projError.message);
const projectId = proj.id;
await admin.from('onto_project_members').upsert(
	[
		{ project_id: projectId, actor_id: main.actorId, role_key: 'owner', access: 'admin' },
		{ project_id: projectId, actor_id: second.actorId, role_key: 'editor', access: 'write' }
	],
	{ onConflict: 'project_id,actor_id' }
);
const one = async (table, row) => {
	const { data, error } = await admin
		.from(table)
		.insert({ project_id: projectId, created_by: main.actorId, ...row })
		.select('id')
		.single();
	if (error) throw new Error(`${table}: ${error.message}`);
	return data.id;
};
const taskId = await one('onto_tasks', {
	title: 'Shared task',
	state_key: 'todo',
	type_key: 'task.default'
});
const goalId = await one('onto_goals', {
	name: 'Archive me goal',
	state_key: 'active',
	type_key: 'goal.default'
});
const planId = await one('onto_plans', {
	name: 'Archive me plan',
	state_key: 'active',
	type_key: 'plan.default'
});
const milestoneId = await one('onto_milestones', {
	title: 'Archive me milestone',
	due_at: day(10)
});
const event = async (title, createdBy, start) => {
	const { data, error } = await admin
		.from('onto_events')
		.insert({
			project_id: projectId,
			owner_entity_type: 'task',
			owner_entity_id: taskId,
			created_by: createdBy,
			title,
			start_at: start,
			end_at: new Date(Date.parse(start) + 3_600_000).toISOString(),
			type_key: 'event.task_work',
			state_key: 'scheduled',
			sync_status: 'synced'
		})
		.select('id')
		.single();
	if (error) throw new Error(`event ${title}: ${error.message}`);
	for (const person of [main, second])
		await admin.from('onto_event_sync').insert({
			event_id: data.id,
			user_id: person.userId,
			provider: 'google',
			external_event_id: `fake-cae-${data.id.slice(0, 8)}-${person.userId.slice(0, 6)}`,
			sync_status: 'synced'
		});
	return data.id;
};
const mainsUpcoming = await event('Main upcoming', main.actorId, day(3));
const secondsUpcoming = await event('Second upcoming', second.actorId, day(4));
await event('Main past', main.actorId, day(-3));

// Main's connector key, limited to this project.
const provisioned = await main.call('POST', '/api/agent-call/callers', {
	provider: 'buildos-e2e',
	caller_key: `connector-archive-e2e-${Date.now()}`,
	scope_mode: 'read_write',
	allowed_project_ids: [projectId]
});
const token = provisioned.data?.credentials?.bearer_token;
const callerId = provisioned.data?.caller?.id;
if (!token)
	throw new Error(`could not make a connector key: ${JSON.stringify(provisioned).slice(0, 300)}`);

let rpcId = 0;
async function tool(name, toolArgs) {
	const res = await fetch(`${base}/mcp/buildos`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			Accept: 'application/json, text/event-stream',
			'MCP-Protocol-Version': '2025-06-18',
			Authorization: `Bearer ${token}`
		},
		body: JSON.stringify({
			jsonrpc: '2.0',
			id: ++rpcId,
			method: 'tools/call',
			params: { name, arguments: toolArgs }
		})
	});
	const text = await res.text();
	const body = JSON.parse(text.startsWith('event:') ? text.split('data: ')[1] : text);
	const result = body.result ?? {};
	let data = result.structuredContent;
	if (!data && result.content?.[0]?.text) {
		try {
			data = JSON.parse(result.content[0].text);
		} catch {
			data = { text: result.content[0].text };
		}
	}
	// The connector answers { op, ok, result | error }.
	const isError = Boolean(result.isError || body.error || data?.ok === false);
	return { isError, data: data?.result ?? data ?? body.error ?? {} };
}
const row = async (table, id) => (await admin.from(table).select('*').eq('id', id).single()).data;

try {
	const archivedTask = await tool('update_onto_task', { task_id: taskId, archived: true });
	check(
		'task archive through the connector succeeds',
		!archivedTask.isError,
		JSON.stringify(archivedTask.data).slice(0, 300)
	);
	const outcomes = Object.fromEntries(
		(archivedTask.data.calendar_event_outcomes ?? []).map((o) => [o.title, o.outcome])
	);
	check(
		"events follow the creator rule: Main's own off everyone, Second's off Main's only, Main's past one kept (unlinked)",
		outcomes['Main upcoming'] === 'deleted_for_everyone' &&
			outcomes['Second upcoming'] === 'removed_from_your_calendar' &&
			outcomes['Main past'] === 'unlinked',
		JSON.stringify(
			Object.fromEntries(Object.entries(archivedTask.data).filter(([k]) => k !== 'task'))
		)
	);
	check("Second's event stays live", !(await row('onto_events', secondsUpcoming)).deleted_at);
	check(
		"Main's own event is removed",
		Boolean((await row('onto_events', mainsUpcoming)).deleted_at)
	);
	const t = await row('onto_tasks', taskId);
	check('task has both archived_at and deleted_at', Boolean(t.archived_at && t.deleted_at));
	await dropJobs();

	const restored = await tool('update_onto_task', { task_id: taskId, archived: false });
	check(
		'task restore through the connector brings all 3 back (2 of them onto calendars)',
		!restored.isError && restored.data.restored_calendar_event_count === 3,
		JSON.stringify(restored.data).slice(0, 300)
	);
	check("Main's own event is live again", !(await row('onto_events', mainsUpcoming)).deleted_at);
	await dropJobs();

	for (const [kind, id, table] of [
		['goal', goalId, 'onto_goals'],
		['plan', planId, 'onto_plans'],
		['milestone', milestoneId, 'onto_milestones']
	]) {
		const archived = await tool(`update_onto_${kind}`, { [`${kind}_id`]: id, archived: true });
		check(
			`${kind}: archive succeeds`,
			!archived.isError,
			JSON.stringify(archived.data).slice(0, 300)
		);
		const r = await row(table, id);
		check(
			`${kind}: archived_at and deleted_at both set`,
			Boolean(r.archived_at && r.deleted_at)
		);
		const activeList = await tool(`list_onto_${kind}s`, { project_id: projectId });
		const archivedList = await tool(`list_onto_${kind}s`, {
			project_id: projectId,
			archived: true
		});
		const ids = (res) => JSON.stringify(res.data).includes(id);
		check(
			`${kind}: gone from the normal list`,
			!activeList.isError && !ids(activeList),
			JSON.stringify(activeList.data).slice(0, 200)
		);
		check(
			`${kind}: found with archived: true`,
			!archivedList.isError && ids(archivedList),
			JSON.stringify(archivedList.data).slice(0, 300)
		);
		const back = await tool(`update_onto_${kind}`, { [`${kind}_id`]: id, archived: false });
		check(`${kind}: restore succeeds`, !back.isError, JSON.stringify(back.data).slice(0, 300));
		const after = await row(table, id);
		check(`${kind}: both columns cleared`, !after.archived_at && !after.deleted_at);
		const again = await tool(`update_onto_${kind}`, { [`${kind}_id`]: id, archived: false });
		check(
			`${kind}: restoring a live one is refused`,
			again.isError,
			JSON.stringify(again.data).slice(0, 200)
		);
	}
} catch (error) {
	failures += 1;
	console.log(`STOPPED: ${error.stack ?? error.message}`);
} finally {
	if (callerId) {
		const revoked = await main.call('DELETE', '/api/agent-call/callers', {
			caller_id: callerId
		});
		if (revoked.status !== 200) console.log(`could not revoke the test key ${callerId}`);
		// Revoking only marks the row; delete it so the test account stays empty
		// (docs/testing/TEST_ACCOUNTS.md).
		await admin.from('external_agent_callers').delete().eq('id', callerId);
	}
	await cleanup();
	console.log(failures ? `${failures} FAILED` : 'ALL PASS');
}
