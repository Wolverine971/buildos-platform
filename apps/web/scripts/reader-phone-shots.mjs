// apps/web/scripts/reader-phone-shots.mjs
//
// Phone screenshots of the item reader (the sheet that opens a doc, task, goal, plan or
// milestone on /projects), as the test account, against a running web server and the database
// it points at. Free: no model calls; any background work the fixture queues is dropped.
//
//   node apps/web/scripts/reader-phone-shots.mjs --base http://localhost:5180 --out /abs/dir [--keep]
//
// Seeds "RPS · Spring Range Season" (a goal, plan, milestone, three tasks, two docs with real
// text) and saves numbered iPhone 14 screenshots: the workspace, the project card, then each
// item kind in the reader (top, scrolled to the end, Details, editing). Cleans up unless --keep.

import { mkdirSync } from 'node:fs';
import {
	createAdmin,
	dropQueuedJobs,
	readWebEnv,
	signInTestAccount
} from './lib/test-accounts.mjs';

const env = readWebEnv();
const args = process.argv.slice(2);
const arg = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const base = arg('--base', 'http://localhost:5180');
const out = arg('--out', '/tmp/reader-phone-shots');
const keep = args.includes('--keep');
mkdirSync(out, { recursive: true });
const admin = createAdmin(env);
const PREFIX = 'RPS · ';
const startedAt = new Date().toISOString();
const owner = await signInTestAccount({ which: 'main', base, env, admin });

async function cleanup() {
	const { data: projects } = await admin
		.from('onto_projects')
		.select('id')
		.like('name', `${PREFIX}%`)
		.eq('created_by', owner.actorId);
	const ids = (projects ?? []).map((row) => row.id);
	if (!ids.length) return;
	await admin.from('onto_edges').delete().in('project_id', ids);
	for (const table of [
		'onto_tasks',
		'onto_documents',
		'onto_goals',
		'onto_plans',
		'onto_milestones'
	])
		await admin.from(table).delete().in('project_id', ids);
	const { error } = await admin.from('onto_projects').delete().in('id', ids);
	if (error) console.log(`cleanup: ${error.message}; remove ${PREFIX}* by hand`);
}
await cleanup();

const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString();
const { data: proj, error: projError } = await admin
	.from('onto_projects')
	.insert({
		name: `${PREFIX}Spring Range Season`,
		type_key: 'project.base',
		created_by: owner.actorId,
		description: 'Fill the spring classes and launch the new course.'
	})
	.select('id')
	.single();
if (projError) throw new Error(`project: ${projError.message}`);
const projectId = proj.id;
await admin
	.from('onto_project_members')
	.upsert(
		{ project_id: projectId, actor_id: owner.actorId, role_key: 'owner', access: 'admin' },
		{ onConflict: 'project_id,actor_id' }
	);
const by = { project_id: projectId, created_by: owner.actorId };
async function one(table, row) {
	const { data, error } = await admin
		.from(table)
		.insert({ ...by, ...row })
		.select('id')
		.single();
	if (error) throw new Error(`${table}: ${error.message}`);
	return data.id;
}

const longDoc = `## The idea

A short holiday video where a handful of members each record one line, cut together into one gloriously amateur ensemble.

## What we have

- Audio recorded (the host's recorded audio is the spine of the piece).
- Three volunteers so far.

## How it comes together

- Recruit a handful of members to each record one line (newer members are natural recruits).
- Cut the individual lines into one ensemble against the recorded audio.
- The host as "conductor," cutting in over the ensemble.

## Payoff / release

- Straight-faced "holiday special" drop around the holidays, captioned as if it were a serious production.

## Open questions

- Which members to feature.
- Exact release window.`;

const goal = await one('onto_goals', {
	name: 'Fill the spring classes',
	state_key: 'active',
	target_date: day(60),
	description: 'Every spring class at least 80% full by opening week.'
});
const plan = await one('onto_plans', {
	name: 'Outreach plan',
	type_key: 'plan.default',
	state_key: 'active',
	description: 'Email, flyers at the range, and two local partner posts.'
});
const milestone = await one('onto_milestones', {
	title: 'Soft launch',
	due_at: day(12),
	description: 'Booking page live for past students only.'
});
const task = (title, extra = {}) =>
	one('onto_tasks', { title, state_key: 'todo', type_key: 'task.default', ...extra });
const tQr = await task('Build QR codes for the flyers', {
	due_at: day(4),
	priority: 2,
	description: 'One code per flyer so we can see which spot works. Link to the booking page.'
});
const tEmail = await task('Write the launch email', { state_key: 'in_progress', due_at: day(10) });
const tDone = await task('Claim the listings', {
	state_key: 'done',
	due_at: day(-3),
	completed_at: day(-1)
});
const doc = await one('onto_documents', {
	title: 'Holiday video idea: the ensemble cut',
	type_key: 'document.default',
	state_key: 'draft',
	content: longDoc
});
const doc2 = await one('onto_documents', {
	title: 'Flyer copy',
	type_key: 'document.default',
	state_key: 'review',
	content: 'Spring classes are open. Scan the code to book.'
});
await admin
	.from('onto_projects')
	.update({
		doc_structure: {
			version: 1,
			root: [
				{ id: doc, title: 'Holiday video idea: the ensemble cut', order: 0, children: [] },
				{ id: doc2, title: 'Flyer copy', order: 1, children: [] }
			]
		}
	})
	.eq('id', projectId);
const edge = (src_kind, src_id, rel, dst_kind, dst_id) => ({
	project_id: projectId,
	src_kind,
	src_id,
	rel,
	dst_kind,
	dst_id
});
const { error: edgeError } = await admin
	.from('onto_edges')
	.insert([
		edge('goal', goal, 'has_milestone', 'milestone', milestone),
		edge('goal', goal, 'has_plan', 'plan', plan),
		edge('plan', plan, 'has_task', 'task', tQr),
		edge('plan', plan, 'has_task', 'task', tEmail),
		edge('plan', plan, 'has_task', 'task', tDone),
		edge('task', tQr, 'targets_milestone', 'milestone', milestone),
		edge('task', tQr, 'task_has_document', 'document', doc2),
		edge('goal', goal, 'has_document', 'document', doc)
	]);
if (edgeError) throw new Error(`edges: ${edgeError.message}`);
await dropQueuedJobs(admin, owner.userId, startedAt);

const { chromium, devices } = await import('@playwright/test');
const browser = await chromium.launch({ args: ['--js-flags=--max-old-space-size=4096'] });
const context = await browser.newContext({ ...devices['iPhone 14'] });
await context.addCookies(
	owner.cookie.split('; ').map((pair) => {
		const i = pair.indexOf('=');
		return { name: pair.slice(0, i), value: pair.slice(i + 1), url: base };
	})
);
let page;
async function fresh(path) {
	if (page) await page.close();
	page = await context.newPage();
	page.on('pageerror', (error) => {
		if (!/WebSocket closed without opened/.test(error.message))
			console.log(`page error: ${error.message}`);
	});
	page.on('load', () => {
		page.getByRole('button', { name: 'Necessary only' })
			.click({ timeout: 20000 })
			.catch(() => {});
		page.getByRole('button', { name: "I'll do this later" })
			.click({ timeout: 20000 })
			.catch(() => {});
	});
	await page.goto(`${base}${path}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
	await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
}

let n = 0;
async function shot(name) {
	await page.waitForTimeout(700);
	n += 1;
	const path = `${out}/${String(n).padStart(2, '0')}-${name}.png`;
	await page.screenshot({ path });
	console.log(`saved ${path}`);
}
const reader = () => page.locator('[data-autoscroll]').last();
async function toEnd() {
	await reader().evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
}
async function bigger() {
	// Tap the handle, as a finger would (there is no arrow button any more).
	await page.locator('.reader .grab').first().click();
}

async function readerSet(kind, id, heading, label, { edit = false } = {}) {
	await fresh(`/projects?open=${kind}:${id}`);
	await page.getByRole('heading', { name: heading }).first().waitFor({ timeout: 90000 });
	await page.waitForTimeout(1500);
	await shot(`${label}-opens`);
	await bigger();
	await shot(`${label}-full-height`);
	await page
		.getByText(/Loading links/)
		.first()
		.waitFor({ state: 'detached', timeout: 15000 })
		.catch(() => {});
	await toEnd();
	await shot(`${label}-end`);
	const details = page.getByRole('button', { name: 'Details', exact: true });
	if (await details.isVisible().catch(() => false)) {
		await reader().evaluate((el) => el.scrollTo({ top: 0 }));
		await details.click();
		await page
			.getByRole('complementary', { name: 'Details' })
			.waitFor({ timeout: 15000 })
			.catch(() => {});
		await page
			.getByText(/Loading (links|collaborators)/)
			.first()
			.waitFor({ state: 'detached', timeout: 15000 })
			.catch(() => {});
		await shot(`${label}-details`);
		// Facts change here: open the Status row's picker.
		const status = page.getByRole('button', { name: /^Status: / });
		if (await status.first().isVisible().catch(() => false)) {
			await status.first().click();
			await shot(`${label}-details-status`);
			await page.keyboard.press('Escape');
			await page.waitForTimeout(300);
		}
		await page
			.getByRole('button', { name: /^Back to / })
			.click()
			.catch(() => {});
	}
	// Archive / Delete sits at the end and asks first, listing what it is connected to.
	const removeButton = page.getByRole('button', { name: /^(Archive|Delete) this / }).first();
	if (await removeButton.isVisible().catch(() => false)) {
		await removeButton.scrollIntoViewIfNeeded();
		await shot(`${label}-remove-button`);
		await removeButton.click();
		await page
			.getByText(/Checking what it's connected to/)
			.waitFor({ state: 'detached', timeout: 15000 })
			.catch(() => {});
		await shot(`${label}-remove-confirm`);
		await page.getByRole('button', { name: 'Cancel' }).last().click();
		await page.waitForTimeout(400);
	}
	if (edit) {
		await page
			.getByRole('tab', { name: 'Edit' })
			.first()
			.click()
			.catch(() => {});
		await page.waitForTimeout(2500);
		await shot(`${label}-editing`);
	}
}

try {
	await fresh('/projects');
	await page.waitForTimeout(2500);
	await shot('workspace');

	await fresh(`/projects?open=project:${projectId}`);
	await page.getByText(`${PREFIX}Spring Range Season`).first().waitFor({ timeout: 90000 });
	await page.waitForTimeout(2500);
	await shot('project-card');

	await readerSet('document', doc, /Holiday video idea/, 'doc', { edit: true });
	await readerSet('task', tQr, /Build QR codes/, 'task', { edit: true });
	await readerSet('task', tDone, /Claim the listings/, 'task-done');
	await readerSet('goal', goal, /Fill the spring classes/, 'goal');
	await readerSet('plan', plan, /Outreach plan/, 'plan');
	await readerSet('milestone', milestone, /Soft launch/, 'milestone');

	// Archive from the end of the doc, through the confirm: it slides off, the toast offers Undo.
	await fresh(`/projects?open=document:${doc2}`);
	await page
		.getByRole('heading', { name: /Flyer copy/ })
		.first()
		.waitFor({ timeout: 90000 });
	await page.waitForTimeout(1500);
	await page
		.getByRole('button', { name: /^(Archive|Delete) this / })
		.first()
		.click();
	await page.getByRole('button', { name: 'Archive doc' }).click();
	await page.waitForTimeout(1200);
	await shot('after-archive');
} catch (error) {
	console.log(`STOPPED: ${error.message}`);
	await page?.screenshot({ path: `${out}/stopped.png` });
} finally {
	await browser.close();
	if (!keep) await cleanup();
	else console.log('kept fixture (--keep)');
}
