// apps/web/scripts/calendar-confirm-shots.mjs
//
// Screenshots of the archive confirm for a task that is on Google Calendar, as the test account
// (phone and desktop). Free: no model calls, no real Google calls (fake ids, queued jobs dropped).
//
//   node apps/web/scripts/calendar-confirm-shots.mjs --base http://localhost:5180 --out /abs/dir
//
// Seeds "CCS · Spring Range Season" shared with the second test account, one task with three
// events: one the test account made (coming up, on a teammate's calendar too), one the teammate
// made (coming up), one past. Opens the task in the reader, presses Archive, saves the confirm.
import { mkdirSync } from 'node:fs';
import { createAdmin, readWebEnv, signInTestAccount } from './lib/test-accounts.mjs';

const env = readWebEnv();
const args = process.argv.slice(2);
const arg = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const base = arg('--base', 'http://localhost:5180');
const out = arg('--out', '/tmp/calendar-confirm-shots');
mkdirSync(out, { recursive: true });
const admin = createAdmin(env);
const PREFIX = 'CCS · ';
const startedAt = new Date().toISOString();
const me = await signInTestAccount({ which: 'main', base, env, admin });
const mate = await signInTestAccount({ which: 'second', base, env, admin });

async function cleanup() {
	for (const person of [me, mate])
		await admin
			.from('queue_jobs')
			.delete()
			.eq('user_id', person.userId)
			.eq('status', 'pending')
			.gte('created_at', startedAt);
	const { data } = await admin
		.from('onto_projects')
		.select('id')
		.like('name', `${PREFIX}%`)
		.eq('created_by', me.actorId);
	const ids = (data ?? []).map((r) => r.id);
	if (!ids.length) return;
	const { data: events } = await admin.from('onto_events').select('id').in('project_id', ids);
	const eventIds = (events ?? []).map((e) => e.id);
	if (eventIds.length) await admin.from('onto_event_sync').delete().in('event_id', eventIds);
	await admin.from('onto_events').delete().in('project_id', ids);
	await admin.from('onto_edges').delete().in('project_id', ids);
	await admin.from('onto_tasks').delete().in('project_id', ids);
	await admin.from('onto_project_members').delete().in('project_id', ids);
	await admin.from('onto_projects').delete().in('id', ids);
}
await cleanup();

const day = (n, hour = 15) => {
	const d = new Date(Date.now() + n * 86_400_000);
	d.setUTCHours(hour, 0, 0, 0);
	return d.toISOString();
};
const { data: proj, error: projError } = await admin
	.from('onto_projects')
	.insert({
		name: `${PREFIX}Spring Range Season`,
		type_key: 'project.base',
		created_by: me.actorId
	})
	.select('id')
	.single();
if (projError) throw new Error(projError.message);
const projectId = proj.id;
await admin.from('onto_project_members').upsert(
	[
		{ project_id: projectId, actor_id: me.actorId, role_key: 'owner', access: 'admin' },
		{ project_id: projectId, actor_id: mate.actorId, role_key: 'editor', access: 'write' }
	],
	{ onConflict: 'project_id,actor_id' }
);
const { data: task } = await admin
	.from('onto_tasks')
	.insert({
		project_id: projectId,
		created_by: me.actorId,
		title: 'Run the spring open house',
		state_key: 'todo',
		type_key: 'task.default',
		due_at: day(5),
		description: 'Two sessions at the range, walk-ins welcome.'
	})
	.select('id')
	.single();
async function event(title, createdBy, start, onCalendars) {
	const { data, error } = await admin
		.from('onto_events')
		.insert({
			project_id: projectId,
			owner_entity_type: 'task',
			owner_entity_id: task.id,
			created_by: createdBy,
			title,
			start_at: start,
			end_at: new Date(Date.parse(start) + 2 * 3_600_000).toISOString(),
			type_key: 'event.task_work',
			state_key: 'scheduled',
			sync_status: 'synced'
		})
		.select('id')
		.single();
	if (error) throw new Error(`event ${title}: ${error.message}`);
	for (const person of onCalendars)
		await admin.from('onto_event_sync').insert({
			event_id: data.id,
			user_id: person.userId,
			provider: 'google',
			external_event_id: `fake-ccs-${data.id.slice(0, 8)}-${person.userId.slice(0, 6)}`,
			sync_status: 'synced'
		});
}
await event('Open house: morning session', me.actorId, day(5, 14), [me, mate]);
await event('Range safety walk-through', mate.actorId, day(4, 18), [me, mate]);
await event('Planning call', me.actorId, day(-6, 16), [me]);

const { chromium, devices } = await import('@playwright/test');
const browser = await chromium.launch();
let n = 0;
async function run(label, contextOptions) {
	const context = await browser.newContext(contextOptions);
	await context.addCookies(
		me.cookie.split('; ').map((pair) => {
			const i = pair.indexOf('=');
			return { name: pair.slice(0, i), value: pair.slice(i + 1), url: base };
		})
	);
	const page = await context.newPage();
	page.on('load', () => {
		page.getByRole('button', { name: 'Necessary only' })
			.click({ timeout: 20000 })
			.catch(() => {});
		page.getByRole('button', { name: "I'll do this later" })
			.click({ timeout: 20000 })
			.catch(() => {});
	});
	await page.goto(`${base}/projects?open=task:${task.id}`, {
		waitUntil: 'domcontentloaded',
		timeout: 90000
	});
	await page
		.getByRole('heading', { name: 'Run the spring open house' })
		.first()
		.waitFor({ timeout: 90000 });
	await page.waitForTimeout(1500);
	const remove = page.getByRole('button', { name: /^(Archive|Delete) this / }).first();
	await remove.scrollIntoViewIfNeeded();
	await remove.click();
	await page
		.getByRole('list', { name: 'Calendar events for this task' })
		.waitFor({ timeout: 30000 });
	await page
		.getByText(/Checking what it's connected to/)
		.waitFor({ state: 'detached', timeout: 15000 })
		.catch(() => {});
	await page.waitForTimeout(800);
	n += 1;
	const path = `${out}/${String(n).padStart(2, '0')}-${label}-archive-confirm.png`;
	await page.screenshot({ path });
	console.log(`saved ${path}`);
	// The bottom of the confirm, where the buttons are.
	await page.evaluate(() => {
		const scrollers = [...document.querySelectorAll('[role="alertdialog"] *')].filter(
			(el) => el.scrollHeight > el.clientHeight + 4
		);
		for (const el of scrollers) el.scrollTop = el.scrollHeight;
	});
	await page.waitForTimeout(500);
	n += 1;
	const path2 = `${out}/${String(n).padStart(2, '0')}-${label}-archive-confirm-bottom.png`;
	await page.screenshot({ path: path2 });
	console.log(`saved ${path2}`);
	await context.close();
}

try {
	await run('phone', { ...devices['iPhone 14'] });
	await run('desktop', { viewport: { width: 1440, height: 900 } });
} finally {
	await browser.close();
	await cleanup();
}
