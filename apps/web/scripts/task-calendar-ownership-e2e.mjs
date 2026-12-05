// apps/web/scripts/task-calendar-ownership-e2e.mjs
//
// "Whoever created the event owns it", end to end with two people, against a running web server
// and the database it points at. Free: no model calls, and no real Google calls (the fixture's
// Google ids are fake and its queued calendar jobs are inspected, then dropped).
//
//   node apps/web/scripts/task-calendar-ownership-e2e.mjs --base http://localhost:5180
//
// Main and Second share a project and a task with three events: Main's (still to come), Second's
// (still to come) and Main's (past), each with a copy on both calendars. Second archives the
// task with the confirm's default choices, then restores it. Checks what each event became and
// which calendar jobs were queued for whom. Cleans up.
import { createAdmin, readWebEnv, signInTestAccount } from './lib/test-accounts.mjs';

const env = readWebEnv();
const args = process.argv.slice(2);
const base = args.includes('--base') ? args[args.indexOf('--base') + 1] : 'http://localhost:5180';
const admin = createAdmin(env);
const PREFIX = 'TCO · ';
const startedAt = new Date().toISOString();
const main = await signInTestAccount({ which: 'main', base, env, admin });
const second = await signInTestAccount({ which: 'second', base, env, admin });
let failures = 0;
const check = (label, ok, detail = '') => {
	if (!ok) failures += 1;
	console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` (${detail})` : ''}`);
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
async function jobsFor(eventIds) {
	const { data } = await admin
		.from('queue_jobs')
		.select('user_id, metadata, status')
		.eq('job_type', 'sync_calendar')
		.gte('created_at', startedAt)
		.in('user_id', [main.userId, second.userId]);
	return (data ?? []).filter((job) => eventIds.includes(job.metadata?.eventId));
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
	await admin.from('onto_tasks').delete().in('project_id', ids);
	await admin.from('onto_project_members').delete().in('project_id', ids);
	await admin.from('onto_projects').delete().in('id', ids);
}
await cleanup();

const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString();
const { data: proj, error: projError } = await admin
	.from('onto_projects')
	.insert({
		name: `${PREFIX}Shared calendar`,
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
const { data: task } = await admin
	.from('onto_tasks')
	.insert({
		project_id: projectId,
		created_by: main.actorId,
		title: 'Shared task',
		state_key: 'todo',
		type_key: 'task.default'
	})
	.select('id')
	.single();
const event = async (title, createdBy, start) => {
	const { data, error } = await admin
		.from('onto_events')
		.insert({
			project_id: projectId,
			owner_entity_type: 'task',
			owner_entity_id: task.id,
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
			external_event_id: `fake-${title.replace(/\W/g, '')}-${person.userId.slice(0, 6)}`,
			sync_status: 'synced'
		});
	return data.id;
};
const mainsUpcoming = await event('Main upcoming', main.actorId, day(3));
const secondsUpcoming = await event('Second upcoming', second.actorId, day(4));
const mainsPast = await event('Main past', main.actorId, day(-3));
const all = [mainsUpcoming, secondsUpcoming, mainsPast];
const rowOf = async (id) =>
	(await admin.from('onto_events').select('deleted_at, props').eq('id', id).single()).data;

try {
	// What Second's confirm shows.
	const listed = await second.call('GET', `/api/onto/tasks/${task.id}/calendar-events`);
	const byTitle = Object.fromEntries((listed.data?.events ?? []).map((e) => [e.title, e]));
	check(
		'confirm lists all three events',
		Object.keys(byTitle).length === 3,
		JSON.stringify(listed).slice(0, 200)
	);
	check(
		"Main's event shows as someone else's, created by Main, default remove-from-mine",
		byTitle['Main upcoming']?.created_by_you === false &&
			Boolean(byTitle['Main upcoming']?.creator_name) &&
			byTitle['Main upcoming']?.default_action === 'delete',
		JSON.stringify(byTitle['Main upcoming'])
	);
	check(
		"Second's own event: created by you, on one teammate's calendar, default delete",
		byTitle['Second upcoming']?.created_by_you === true &&
			byTitle['Second upcoming']?.teammate_copies === 1 &&
			byTitle['Second upcoming']?.default_action === 'delete'
	);
	check('past event defaults to keep', byTitle['Main past']?.default_action === 'keep');

	// Second archives the task with those defaults.
	const choices = Object.fromEntries(
		(listed.data?.events ?? []).map((e) => [e.id, e.default_action])
	);
	const removed = await second.call('DELETE', `/api/onto/tasks/${task.id}`, {
		archive: true,
		calendar_events: choices
	});
	check('archive succeeds', removed.status === 200, JSON.stringify(removed).slice(0, 200));
	const outcomes = Object.fromEntries(
		(removed.data?.calendar ?? []).map((o) => [o.title, o.outcome])
	);
	check(
		"outcomes: own event off everyone, Main's off mine only, past kept",
		outcomes['Second upcoming'] === 'deleted_for_everyone' &&
			outcomes['Main upcoming'] === 'removed_from_your_calendar' &&
			outcomes['Main past'] === 'kept',
		JSON.stringify(outcomes)
	);
	const secondsRow = await rowOf(secondsUpcoming);
	const mainsRow = await rowOf(mainsUpcoming);
	const pastRow = await rowOf(mainsPast);
	check("Second's own event is removed in BuildOS", Boolean(secondsRow.deleted_at));
	check("Main's event stays live in BuildOS", !mainsRow.deleted_at);
	check(
		"Main's event remembers Second's copy came off",
		Boolean(mainsRow.props?.task_removed_copies?.[second.userId])
	);
	check('past event untouched', !pastRow.deleted_at && !pastRow.props?.task_removed_copies);

	const jobs = await jobsFor(all);
	const own = jobs.filter((j) => j.metadata.eventId === mainsUpcoming);
	check(
		"Main's event: one job, Second's copy only",
		own.length === 1 &&
			own[0].user_id === second.userId &&
			own[0].metadata.removeTargetCopyOnly === true &&
			own[0].metadata.action === 'delete',
		JSON.stringify(
			own.map((j) => [
				j.user_id.slice(0, 6),
				j.metadata.action,
				j.metadata.removeTargetCopyOnly
			])
		)
	);
	const everyone = jobs.filter((j) => j.metadata.eventId === secondsUpcoming);
	check(
		"Second's event: a delete job queued (every member's copy, per the project's sync mode)",
		everyone.length >= 1 &&
			everyone.every(
				(j) => j.metadata.action === 'delete' && !j.metadata.removeTargetCopyOnly
			),
		JSON.stringify(everyone.map((j) => [j.user_id.slice(0, 6), j.metadata.action]))
	);
	check('no job for the past event', !jobs.some((j) => j.metadata.eventId === mainsPast));
	await dropJobs();

	// Second restores the task: everything that removal took comes back.
	const restored = await second.call('POST', `/api/onto/tasks/${task.id}/restore`);
	check(
		'restore succeeds and reports 2 events back',
		restored.status === 200 && restored.data?.calendar_restored === 2,
		JSON.stringify(restored).slice(0, 200)
	);
	check("Second's own event is live again", !(await rowOf(secondsUpcoming)).deleted_at);
	check(
		"Main's event no longer marks Second's copy as removed",
		!(await rowOf(mainsUpcoming)).props?.task_removed_copies?.[second.userId]
	);
	const back = await jobsFor(all);
	check(
		'restore queued calendar jobs to put them back',
		back.some(
			(j) => j.metadata.eventId === secondsUpcoming && j.metadata.action === 'upsert'
		) &&
			back.some(
				(j) =>
					j.metadata.eventId === mainsUpcoming &&
					j.metadata.action === 'upsert' &&
					j.user_id === second.userId &&
					j.metadata.restrictToTargetUser === true
			),
		JSON.stringify(
			back.map((j) => [
				j.metadata.eventId.slice(0, 6),
				j.user_id.slice(0, 6),
				j.metadata.action
			])
		)
	);
} catch (error) {
	failures += 1;
	console.log(`STOPPED: ${error.stack ?? error.message}`);
} finally {
	await cleanup();
	console.log(failures ? `${failures} FAILED` : 'ALL PASS');
}
