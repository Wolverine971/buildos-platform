// apps/web/scripts/project-structure-e2e.mjs
//
// The project Structure tab (goals › milestones › plans › tasks), as the test account, against a
// running web server and the database it points at. Free: no model calls; any queued background
// work the fixture starts is dropped.
//
//   node apps/web/scripts/project-structure-e2e.mjs --base http://localhost:5191 \
//     --out /abs/dir [--keep] [--phone]
//
// Seeds "PSE · Range Season" (a goal with two milestones, a plan with three tasks, one task right
// under the goal, a plan and a milestone with no goal, two loose tasks) and checks:
//   - GET /structure reads homes and aims through the shared link meanings
//   - the outline: goal open with its milestone dates, plans closed, "Not filed yet" closed
//   - a filter (Tasks) isolates one kind and shows each task's path; clicking one goes back to
//     the tree with its plan open and "Where it sits" spelled out
//   - Move menu files a loose task under the plan (one home link in the database)
//   - dragging a loose task onto the goal files it there (wide screens)
//   - moving a task to "Not filed yet" drops its home but keeps its milestone aim
//   - Timeline draws the milestones
//   - a plan and a milestone open in the reader beside the outline (no modal), and the
//     milestone's link alone opens it again
// Saves a screenshot per step and prints PASS/FAIL lines. Cleans up unless --keep.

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
const base = arg('--base', 'http://localhost:5191');
const out = arg('--out', '/tmp/project-structure-e2e');
const keep = args.includes('--keep');
const phone = args.includes('--phone');
mkdirSync(out, { recursive: true });
const admin = createAdmin(env);
const PREFIX = 'PSE · ';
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
	for (const table of ['onto_tasks', 'onto_goals', 'onto_plans', 'onto_milestones'])
		await admin.from(table).delete().in('project_id', ids);
	const { error } = await admin.from('onto_projects').delete().in('id', ids);
	if (error) console.log(`cleanup: ${error.message}; remove ${PREFIX}* by hand`);
}
await cleanup();

const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString();
const { data: proj, error: projError } = await admin
	.from('onto_projects')
	.insert({ name: `${PREFIX}Range Season`, type_key: 'project.base', created_by: owner.actorId })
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
const goal = await one('onto_goals', {
	name: 'Fill the spring classes',
	state_key: 'active',
	target_date: day(60)
});
const msSoon = await one('onto_milestones', { title: 'Soft launch', due_at: day(12) });
const msLater = await one('onto_milestones', { title: 'First class runs', due_at: day(40) });
const msLoose = await one('onto_milestones', { title: 'Year-end review', due_at: day(25) });
const plan = await one('onto_plans', {
	name: 'Outreach plan',
	type_key: 'plan.default',
	state_key: 'active'
});
const loosePlan = await one('onto_plans', {
	name: 'Film launch',
	type_key: 'plan.default',
	state_key: 'active'
});
const task = (title, extra = {}) =>
	one('onto_tasks', { title, state_key: 'todo', type_key: 'task.default', ...extra });
const tQr = await task('Build QR codes', { due_at: day(4) });
const tEmail = await task('Write the launch email', { state_key: 'in_progress', due_at: day(10) });
await task('Claim the listings', { state_key: 'done' });
const tFootage = await task('Shoot course footage');
const tLoose1 = await task('Ask Phil about sponsors');
const tLoose2 = await task('Order range targets', { due_at: day(8) });
await task('Teaser cut', { due_at: day(3) });
const tVenue = await task('Book the review venue');

const { data: allTasks } = await admin
	.from('onto_tasks')
	.select('id, title')
	.eq('project_id', projectId);
const idOf = (title) => allTasks.find((row) => row.title === title)?.id;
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
		edge('goal', goal, 'has_milestone', 'milestone', msSoon),
		edge('goal', goal, 'has_milestone', 'milestone', msLater),
		edge('goal', goal, 'has_plan', 'plan', plan),
		edge('plan', plan, 'has_task', 'task', tQr),
		edge('plan', plan, 'has_task', 'task', tEmail),
		edge('plan', plan, 'has_task', 'task', idOf('Claim the listings')),
		edge('goal', goal, 'has_task', 'task', tFootage),
		edge('task', tQr, 'targets_milestone', 'milestone', msSoon),
		edge('plan', loosePlan, 'has_task', 'task', idOf('Teaser cut')),
		edge('milestone', msLoose, 'has_task', 'task', tVenue)
	]);
if (edgeError) throw new Error(`edges: ${edgeError.message}`);
await dropQueuedJobs(admin, owner.userId, startedAt);

let failures = 0;
function check(label, ok, detail = '') {
	if (!ok) failures += 1;
	console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` (${detail})` : ''}`);
}

async function homesOf(id) {
	const { data } = await admin
		.from('onto_edges')
		.select('src_kind, src_id, rel, dst_kind, dst_id')
		.eq('project_id', projectId)
		.or(`src_id.eq.${id},dst_id.eq.${id}`);
	return data ?? [];
}

// ---------- API ----------
const read = await owner.call('GET', `/api/onto/projects/${projectId}/structure`);
check('GET structure answers', read.status === 200, String(read.status));
const payload = read.data ?? {};
check('task in plan has the plan as home', payload.homes?.[tQr]?.id === plan);
check('plan has the goal as home', payload.homes?.[plan]?.id === goal);
check('task aims at its milestone', payload.aims?.[tQr]?.[0]?.id === msSoon);
check('loose task has no home', !payload.homes?.[tLoose1]);
check('sorting is off for the test account', payload.sorter?.available === false);

// ---------- Browser ----------
const { chromium, devices } = await import('@playwright/test');
const browser = await chromium.launch({ args: ['--js-flags=--max-old-space-size=4096'] });
const context = await browser.newContext(
	phone ? { ...devices['iPhone 14'] } : { viewport: { width: 1360, height: 900 } }
);
await context.addCookies(
	owner.cookie.split('; ').map((pair) => {
		const i = pair.indexOf('=');
		return { name: pair.slice(0, i), value: pair.slice(i + 1), url: base };
	})
);
const errors = [];
const page = await context.newPage();
page.on('pageerror', (error) => {
	if (!/WebSocket closed without opened/.test(error.message)) errors.push(error.message);
});
page.on('load', () => {
	page.getByRole('button', { name: 'Necessary only' })
		.click({ timeout: 20000 })
		.catch(() => {});
	page.getByRole('button', { name: "I'll do this later" })
		.click({ timeout: 20000 })
		.catch(() => {});
});
const card = page.locator('article.dk-card-shell');
const shot = (name) => page.screenshot({ path: `${out}/${phone ? 'phone' : 'wide'}-${name}.png` });
const tree = () => card.getByRole('tree', { name: 'Project structure' });

try {
	await page.goto(`${base}/projects?open=project:${projectId}`, {
		waitUntil: 'domcontentloaded'
	});
	await card.getByRole('tab', { name: /Structure/ }).waitFor({ timeout: 60000 });
	await card.getByRole('tab', { name: /Structure/ }).click();
	await tree().waitFor({ timeout: 60000 });
	await tree().getByText('Fill the spring classes').waitFor({ timeout: 30000 });
	await page.waitForTimeout(1200);
	await shot('1-outline');

	check('goal row', await tree().getByText('Fill the spring classes').isVisible());
	const chips = card.getByRole('group', { name: 'Milestones of Fill the spring classes' });
	check('goal shows its milestones as dates', (await chips.getByRole('button').count()) === 2);
	check(
		'plan row with its rollup',
		await tree()
			.getByText(phone ? '1/3' : '1 of 3 done', { exact: true })
			.first()
			.isVisible()
	);
	check('plan starts closed', (await tree().getByText('Build QR codes').count()) === 0);
	check('task right under the goal', await tree().getByText('Shoot course footage').isVisible());
	check(
		'milestone with no goal has a section',
		await tree().getByText('Year-end review').isVisible()
	);
	check('plan with no goal has a section', await tree().getByText('Film launch').isVisible());
	check(
		'"Not filed yet" counts the open loose tasks',
		await tree().getByText('2 open tasks with no goal or plan').isVisible()
	);

	// A filter isolates one kind; clicking an item shows where it sits.
	await card.getByRole('button', { name: /^Tasks/ }).click();
	await page.waitForTimeout(500);
	await shot('2-tasks-filter');
	const qrRow = tree()
		.getByRole('button', { name: /Build QR codes/ })
		.first();
	check(
		'Tasks filter shows the path under each task',
		((await qrRow.textContent()) ?? '').includes('Fill the spring classes')
	);
	check(
		'Tasks filter hides goals',
		(await tree().locator(`[data-row-key="${goal}"]`).count()) === 0
	);
	await qrRow.click();
	await page.waitForTimeout(1200);
	const trail = card.getByRole('navigation', { name: 'Where it sits' });
	check(
		'click goes back to the whole tree',
		(await card.getByRole('button', { name: /^Everything/ }).getAttribute('aria-pressed')) ===
			'true'
	);
	check(
		'"Where it sits" spells out the path',
		/Fill the spring classes.*Outreach plan.*Build QR codes/s.test(
			(await trail.textContent()) ?? ''
		)
	);
	check(
		'its plan opened to show it',
		await tree().getByText('Build QR codes').first().isVisible()
	);
	check('the task opened in the reader', page.url().includes(`open=task:${tQr}`), page.url());
	await shot('3-where-it-sits');
	await page.keyboard.press('Escape');
	await page.waitForTimeout(800);

	// Plans and milestones open in the reader beside the outline, like tasks: never a modal.
	await tree().locator(`[data-row-key="${plan}"] button.main`).click();
	await page.waitForTimeout(1500);
	check('a plan opens in the reader', page.url().includes(`open=plan:${plan}`), page.url());
	// On phones the reader is a sheet over the card, outside it.
	check(
		'…showing the plan',
		await page.getByRole('heading', { name: 'Outreach plan' }).isVisible()
	);
	check('…not in a modal', (await page.getByRole('dialog').count()) === 0);
	check('…and it unfolds in the outline', (await tree().getByText('Build QR codes').count()) > 0);
	await shot('3b-plan-in-reader');
	if (phone) {
		await page.keyboard.press('Escape');
		await page.waitForTimeout(800);
	}
	await card
		.getByRole('group', { name: 'Milestones of Fill the spring classes' })
		.getByRole('button', { name: /Soft launch/ })
		.click();
	await page.waitForTimeout(1500);
	check(
		'a milestone opens in the reader',
		page.url().includes(`open=milestone:${msSoon}`),
		page.url()
	);
	check(
		'…showing the milestone',
		await page.getByRole('heading', { name: 'Soft launch' }).isVisible()
	);
	check('…not in a modal', (await page.getByRole('dialog').count()) === 0);
	await shot('3c-milestone-in-reader');
	const milestoneLink = page.url();
	await page.keyboard.press('Escape');
	await page.waitForTimeout(800);

	// Move menu: a loose task goes under the plan.
	await tree()
		.getByRole('button', { name: /Not filed yet/ })
		.click();
	await page.waitForTimeout(400);
	await tree().getByRole('button', { name: 'Move Ask Phil about sponsors' }).click();
	const menu = tree().getByRole('menu', { name: 'Move Ask Phil about sponsors under' });
	await menu.waitFor({ timeout: 10000 });
	await shot('4-move-menu');
	await menu.getByRole('menuitem', { name: /Outreach plan/ }).click();
	await page.waitForTimeout(2500);
	const loose1 = await homesOf(tLoose1);
	check(
		'Move files it under the plan',
		loose1.some((e) => e.src_id === plan && e.dst_id === tLoose1),
		JSON.stringify(loose1.map((e) => e.rel))
	);

	// Drag (wide screens): a loose task onto the goal.
	if (!phone) {
		await tree()
			.getByRole('button', { name: /Not filed yet/ })
			.waitFor();
		const source = tree().locator('[data-row-key]', { hasText: 'Order range targets' }).first();
		const target = tree()
			.locator('[data-row-key]', { hasText: 'Fill the spring classes' })
			.first();
		await source.dragTo(target.locator('.row').first());
		await page.waitForTimeout(2500);
		const loose2 = await homesOf(tLoose2);
		check(
			'dragging onto the goal files it there',
			loose2.some((e) => e.src_id === goal && e.dst_id === tLoose2),
			JSON.stringify(loose2.map((e) => `${e.src_kind}-${e.rel}`))
		);
		await shot('5-after-drag');
	}

	// Unfile: the home goes, the milestone aim stays.
	await card.getByRole('button', { name: /^Tasks/ }).click();
	await tree()
		.getByRole('button', { name: /Build QR codes/ })
		.first()
		.click();
	await page.waitForTimeout(1000);
	await page.keyboard.press('Escape');
	await page.waitForTimeout(600);
	await tree().getByRole('button', { name: 'Move Build QR codes' }).click();
	await tree()
		.getByRole('menu', { name: 'Move Build QR codes under' })
		.getByRole('menuitem', { name: 'Not filed yet' })
		.click();
	await page.waitForTimeout(2500);
	const qr = await homesOf(tQr);
	check(
		'moved to "Not filed yet": no home left',
		!qr.some((e) => e.rel === 'has_task'),
		JSON.stringify(qr.map((e) => e.rel))
	);
	check(
		'…and its milestone aim is kept',
		qr.some((e) => e.rel === 'targets_milestone')
	);

	// A task kept in a milestone with no goal shows under it; Undo puts it back there.
	await card.getByRole('button', { name: /^Everything/ }).click();
	await tree().getByRole('button', { name: 'Expand Year-end review' }).click();
	await page.waitForTimeout(400);
	check(
		'task in a goal-less milestone shows under it',
		await tree().getByText('Book the review venue').isVisible()
	);
	await tree().getByRole('button', { name: 'Move Book the review venue' }).click();
	await tree()
		.getByRole('menu', { name: 'Move Book the review venue under' })
		.getByRole('menuitem', { name: /Outreach plan/ })
		.click();
	await page.waitForTimeout(2000);
	await page.getByRole('button', { name: 'Undo' }).last().click();
	await page.waitForTimeout(2500);
	const venue = await homesOf(tVenue);
	check(
		'Undo puts it back in the milestone',
		venue.some((e) => e.src_id === msLoose && e.dst_id === tVenue) &&
			!venue.some((e) => e.src_id === plan),
		JSON.stringify(venue.map((e) => `${e.src_kind}-${e.rel}`))
	);

	// Timeline.
	if (!phone) {
		await card.getByRole('button', { name: 'Timeline' }).click();
		await page.waitForTimeout(1200);
		await shot('6-timeline');
		check(
			'timeline draws the milestones',
			(await card.getByRole('button', { name: /^Milestone / }).count()) >= 3
		);
		await card.getByRole('button', { name: 'Outline' }).click();
	}

	check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));

	// The milestone's link alone (a reload, or sent to someone) opens it again. A fresh tab
	// after closing this one: two heavy dev-server pages at once can crash headless Chromium.
	await page.close();
	const linked = await context.newPage();
	await linked.goto(milestoneLink, { waitUntil: 'domcontentloaded' });
	const linkedHeading = linked.getByRole('heading', { name: 'Soft launch' });
	await linkedHeading.waitFor({ timeout: 60000 }).catch(() => {});
	check('the link alone opens the milestone', await linkedHeading.isVisible(), linked.url());
} catch (error) {
	failures += 1;
	console.log(`FAIL run stopped: ${error instanceof Error ? error.message : error}`);
	await shot('error').catch(() => {});
} finally {
	await browser.close();
	if (!keep) await cleanup();
	await dropQueuedJobs(admin, owner.userId, startedAt);
	console.log(failures ? `${failures} failed` : 'all passed');
	process.exit(failures ? 1 : 0);
}
