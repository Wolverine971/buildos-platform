// apps/web/scripts/project-popup-e2e.mjs
//
// The merged project popup on /projects (the whole project view inside the desktop card), as
// the test account, against a running web server and the database it points at. Free: no
// model calls; background work the fixture queues is dropped.
//
//   node apps/web/scripts/project-popup-e2e.mjs --base http://localhost:5191 \
//     --out /abs/dir [--keep] [--phone]
//
// Seeds "PPE · Spring Launch" (tasks in three states, a goal, a plan, a milestone, a risk, a
// doc) with one sub-project, opens it from /projects?open=project:<id>, and checks: the
// header's tools and the card's crumb/Collapse are there; the tabs include Nested projects;
// Structure switches between Outline and Board; a task opens in the reader with ?open=task:<id> and
// Escape closes it before Escape collapses the card. Saves a screenshot per step and prints
// PASS/FAIL lines. Cleans up unless --keep.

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
const out = arg('--out', '/tmp/project-popup-e2e');
const keep = args.includes('--keep');
const phone = args.includes('--phone');
mkdirSync(out, { recursive: true });
const admin = createAdmin(env);
const PREFIX = 'PPE · ';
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
	for (const table of [
		'onto_tasks',
		'onto_documents',
		'onto_goals',
		'onto_plans',
		'onto_milestones',
		'onto_risks'
	])
		await admin.from(table).delete().in('project_id', ids);
	// Children first: a parent can't go while a sub-project points at it.
	const { error: childError } = await admin
		.from('onto_projects')
		.delete()
		.in('id', ids)
		.not('parent_project_id', 'is', null);
	const { error: parentError } = await admin.from('onto_projects').delete().in('id', ids);
	if (childError || parentError)
		console.log(`cleanup: ${(childError ?? parentError).message}; remove ${PREFIX}* by hand`);
}
await cleanup();

async function project(name, extra = {}) {
	const { data, error } = await admin
		.from('onto_projects')
		.insert({
			name: `${PREFIX}${name}`,
			type_key: 'project.base',
			created_by: owner.actorId,
			...extra
		})
		.select('id')
		.single();
	if (error) throw new Error(`project ${name}: ${error.message}`);
	await admin
		.from('onto_project_members')
		.upsert(
			{ project_id: data.id, actor_id: owner.actorId, role_key: 'owner', access: 'admin' },
			{ onConflict: 'project_id,actor_id' }
		);
	return data.id;
}

const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString();
const launch = await project('Spring Launch', {
	description: 'Get the product in front of 40 beta users by mid-December.',
	next_step_short: 'Finish the pricing page copy, then send the beta invite.'
});
const child = await project('Launch video');
const nested = await owner.call('PUT', `/api/onto/projects/${child}/parent`, {
	parent_project_id: launch
});
if (nested.status !== 200)
	throw new Error(`nest: ${nested.status} ${JSON.stringify(nested.error)}`);
const by = { project_id: launch, created_by: owner.actorId };
const { data: taskRows, error: taskError } = await admin
	.from('onto_tasks')
	.insert([
		{
			...by,
			title: 'Write pricing page copy',
			state_key: 'in_progress',
			due_at: day(0),
			type_key: 'task.default'
		},
		{
			...by,
			title: 'Record the demo video',
			state_key: 'todo',
			due_at: day(2),
			type_key: 'task.default'
		},
		{
			...by,
			title: 'Send the beta invite email',
			state_key: 'todo',
			due_at: day(5),
			type_key: 'task.default'
		},
		{ ...by, title: 'Pick the launch date', state_key: 'done', type_key: 'task.default' }
	])
	.select('id, title');
if (taskError) throw new Error(`tasks: ${taskError.message}`);
const seeds = [
	admin.from('onto_goals').insert({
		...by,
		name: 'Launch to 40 beta users',
		state_key: 'active',
		target_date: day(12)
	}),
	admin
		.from('onto_plans')
		.insert({ ...by, name: 'Launch week plan', type_key: 'plan.default', state_key: 'active' }),
	admin.from('onto_milestones').insert({ ...by, title: 'Beta invites out', due_at: day(5) }),
	admin
		.from('onto_risks')
		.insert({ ...by, title: 'Sign-up bug on iPhone could block beta users' }),
	admin.from('onto_documents').insert({
		...by,
		title: 'Launch plan',
		type_key: 'document.default',
		state_key: 'draft',
		content: 'One email, one post, one video.'
	})
];
for (const result of await Promise.all(seeds))
	if (result.error) console.log(`seed warning: ${result.error.message}`);
await dropQueuedJobs(admin, owner.userId, startedAt);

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
let page;
let card;
// The unbundled dev build crashes a headless tab that navigates twice: one tab per address.
async function freshPage() {
	await page?.close();
	page = await context.newPage();
	// The dev server's live-reload socket drops under headless runs; that isn't the app.
	page.on('pageerror', (error) => {
		if (!/WebSocket closed without opened/.test(error.message)) errors.push(error.message);
	});
	page.on('load', () => {
		page.getByRole('button', { name: 'Necessary only' })
			.click({ timeout: 20000 })
			.catch(() => {});
	});
	card = page.locator('article.dk-card-shell');
}
await freshPage();

let failures = 0;
function check(label, ok, detail = '') {
	if (!ok) failures += 1;
	console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` (${detail})` : ''}`);
}
const shot = (name) => page.screenshot({ path: `${out}/${phone ? 'phone' : 'wide'}-${name}.png` });

try {
	await page.goto(`${base}/projects?open=project:${launch}`, { waitUntil: 'domcontentloaded' });
	await card.waitFor({ timeout: 60000 });
	await card.getByRole('tab', { name: /Overview/ }).waitFor({ timeout: 60000 });
	await card.getByText('1 goal').first().waitFor({ timeout: 60000 });
	await page.waitForTimeout(800);
	await shot('1-overview');

	check(
		'crumb back to Workspace',
		await card.getByRole('button', { name: 'Workspace', exact: true }).isVisible()
	);
	// Phones drop the card's own buttons (the crumb collapses) so the name keeps its room.
	const collapseShown = await card
		.getByRole('button', { name: /Collapse/ })
		.first()
		.isVisible();
	check(
		phone ? 'no Collapse button on phones' : 'Collapse button',
		phone ? !collapseShown : collapseShown
	);
	const title = card.getByRole('heading', { level: 1 });
	const clipped = await title
		.evaluate(
			(el) => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1
		)
		.catch(() => null);
	check('project name not cut off', clipped === false, `clipped=${clipped}`);
	check(
		'project ⋯ menu',
		(await card.getByRole('button', { name: /Project options/ }).count()) > 0
	);
	check('status pill', (await card.locator('text=/Active|Planning/').count()) > 0);
	for (const name of ['Overview', 'Structure', 'Knowledge base', 'Activity', 'Mentioned', 'Nested'])
		check(
			`tab ${name}`,
			(await card.getByRole('tab', { name: new RegExp(name) }).count()) === 1
		);
	// Goals, plans and milestones moved to Structure; Overview sums them up in one line.
	check(
		'Overview sums up the structure',
		await card.getByRole('button', { name: /1 goal · 1 milestone · 1 plan/ }).isVisible()
	);
	check(
		'no goal rows on Overview',
		(await card.getByText('Launch to 40 beta users').count()) === 0
	);
	const order = await card.evaluate((root) => {
		const text = root.textContent ?? '';
		return [text.indexOf('Start Here'), text.indexOf('1 goal')];
	});
	check('Start Here sits above the summary', order[0] >= 0 && order[0] < order[1], `${order}`);

	// Back from an editor closes the editor, not the card (the milestone opens from Structure).
	await card.getByRole('tab', { name: /Structure/ }).click();
	await card
		.getByRole('button', { name: /Beta invites out/ })
		.first()
		.click();
	const editor = page.getByRole('dialog').first();
	await editor.waitFor({ timeout: 30000 });
	await page.goBack();
	await page.waitForTimeout(800);
	check('Back closes the milestone editor', (await page.getByRole('dialog').count()) === 0);
	check('the card stays open after Back', await card.isVisible());

	check(
		'no sub-project list on Overview (it lives in Nested projects)',
		(await card.getByText('Launch video').count()) === 0
	);

	await card.getByRole('tab', { name: /Structure/ }).click();
	await card.getByRole('button', { name: 'Board' }).first().waitFor({ timeout: 30000 });
	await card.getByRole('button', { name: 'Board' }).first().click();
	await card.locator('[aria-label="Task kanban board"]').waitFor({ timeout: 30000 });
	await page.waitForTimeout(500);
	await shot('2-board');
	check('board shows', await card.locator('[aria-label="Task kanban board"]').isVisible());

	await card.getByRole('button', { name: 'Outline' }).first().click();
	// The seeded tasks have no goal or plan: they wait in "Not filed yet".
	await card.getByRole('button', { name: /Not filed yet/ }).click();
	await page.waitForTimeout(400);
	await shot('3-outline');
	check(
		'board hidden in outline view',
		!(await card.locator('[aria-label="Task kanban board"]').isVisible())
	);
	check('outline shows the task', await card.getByText('Record the demo video').first().isVisible());

	await card.getByText('Record the demo video').first().click();
	await page.waitForURL(/open=task/, { timeout: 15000 }).catch(() => {});
	await page.waitForTimeout(1500);
	await shot('4-task-reader');
	const taskId = taskRows.find((row) => row.title === 'Record the demo video')?.id;
	check(
		'reader opens the task in the address',
		page.url().includes(`open=task:${taskId}`),
		page.url()
	);

	await page.keyboard.press('Escape');
	await page.waitForTimeout(800);
	check(
		'Escape closes the reader first',
		page.url().includes(`open=project:${launch}`),
		page.url()
	);
	check('card still open after the first Escape', await card.isVisible());

	// Move a task to the sub-project from the reader, then it leaves this project's list.
	await card.getByRole('tab', { name: /Structure/ }).click();
	await card.getByText('Send the beta invite email').first().click();
	await page.waitForURL(/open=task/, { timeout: 15000 }).catch(() => {});
	const move = card.getByRole('button', { name: /^Move$/ });
	if (phone) {
		check('Move lives in the wide reader (phones use the sheet)', true);
		await page.keyboard.press('Escape');
	} else {
		await move.first().click();
		const picker = page.getByRole('dialog', { name: /Move “Send the beta invite email” to/ });
		await picker.waitFor({ timeout: 15000 });
		await picker
			.getByRole('button', { name: /Launch video/ })
			.first()
			.click();
		const confirm = page.getByRole('dialog', { name: /Move “Send the beta invite email” to/ });
		const go = confirm.getByRole('button', { name: /^Move$/ });
		await go.waitFor({ timeout: 15000 });
		await page.waitForFunction(
			() =>
				[...document.querySelectorAll('[role=dialog] button')].some(
					(b) => b.textContent?.trim() === 'Move' && !b.disabled
				),
			null,
			{ timeout: 15000 }
		);
		await go.click();
		await page.waitForTimeout(2500);
		await shot('4c-moved');
		const { data: moved } = await admin
			.from('onto_tasks')
			.select('project_id')
			.eq('title', 'Send the beta invite email')
			.eq('created_by', owner.actorId)
			.maybeSingle();
		check('the task moved to the sub-project', moved?.project_id === child, moved?.project_id);
		check('the reader closed on the moved task', !page.url().includes('open=task'), page.url());
		check(
			'the list no longer shows it',
			(await card.getByText('Send the beta invite email').count()) === 0
		);
	}

	// The old full-page address forwards into the card, carrying its tab and item.
	await freshPage();
	await page.goto(`${base}/projects/${launch}?view=work`, { waitUntil: 'domcontentloaded' });
	await card
		.getByRole('tab', { name: /Structure/ })
		.waitFor({ timeout: 60000 })
		.catch(async () => {
			await shot('err-old-address');
			throw new Error(`old address landed on ${page.url()}`);
		});
	await page.waitForTimeout(800);
	check(
		'old address lands on /projects',
		new URL(page.url()).pathname === '/projects',
		page.url()
	);
	check(
		'old ?view=work opens on Tasks',
		(await card.getByRole('tab', { name: /Structure/ }).getAttribute('aria-selected')) === 'true'
	);
	check('the link’s tab leaves the address', !page.url().includes('view='), page.url());
	// Open the sub-project from here: the link's Tasks tab must not follow it.
	await card.getByRole('tab', { name: /Nested/ }).click();
	await card
		.getByRole('button', { name: /Launch video/ })
		.first()
		.click();
	await card.getByRole('heading', { name: /Launch video/ }).waitFor({ timeout: 60000 });
	await page.waitForTimeout(600);
	check(
		'the next project opens on Overview, not the link’s tab',
		(await card.getByRole('tab', { name: /Overview/ }).getAttribute('aria-selected')) === 'true'
	);

	await freshPage();
	await page.goto(`${base}/projects/${launch}?entity=task&entity_id=${taskId}`, {
		waitUntil: 'domcontentloaded'
	});
	await card.getByRole('tab', { name: /Overview/ }).waitFor({ timeout: 60000 });
	await page.waitForTimeout(2000);
	await page
		.getByText('Docs for this task')
		.first()
		.waitFor({ timeout: 30000 })
		.catch(() => {});
	await shot('4b-old-task-link');
	check(
		'old task link opens the task in the reader',
		await page.getByText('Docs for this task').first().isVisible(),
		page.url()
	);
	await page.keyboard.press('Escape');
	await page.waitForTimeout(600);

	// Docs and tasks have no pages of their own: an old doc link opens it in the card.
	const { data: docRow } = await admin
		.from('onto_documents')
		.select('id')
		.eq('project_id', launch)
		.eq('title', 'Launch plan')
		.maybeSingle();
	await freshPage();
	await page.goto(`${base}/projects/${launch}/documents/${docRow?.id}`, {
		waitUntil: 'domcontentloaded'
	});
	await page
		.getByText('One email, one post, one video.')
		.first()
		.waitFor({ timeout: 60000 })
		.catch(() => {});
	await shot('7-old-doc-link');
	check(
		'old doc page opens the doc in the card',
		page.url().includes(`open=document:${docRow?.id}`),
		page.url()
	);
	check(
		'the doc reads in the card',
		await page.getByText('One email, one post, one video.').first().isVisible()
	);
	check(
		'no "Page" link inside the card',
		(await card.getByRole('link', { name: /^Page$/ }).count()) === 0
	);
	// Organize opens inside the card from the ⋯ menu, even with the doc open (it once
	// flashed and vanished: closing the reader stepped history back over it).
	// On phones the doc is a sheet over the card, ⋯ included: close it first.
	if (phone) {
		await page.keyboard.press('Escape');
		await page.waitForTimeout(600);
	}
	await card
		.getByRole('button', { name: /Project options/ })
		.first()
		.click();
	await page.getByRole('menuitem', { name: /Organize/ }).click();
	let organizeHeading = card.getByRole('heading', { name: 'Organize', level: 1 });
	await organizeHeading.waitFor({ timeout: 60000 });
	await page.waitForTimeout(1500);
	await shot('8-organize');
	check(
		'Organize stays open (chosen with a doc open on wide screens)',
		await organizeHeading.isVisible()
	);
	check(
		'the doc closes for it',
		!(await page.getByText('One email, one post, one video.').first().isVisible())
	);
	check(
		'Organize opens inside the card',
		new URL(page.url()).pathname === '/projects',
		page.url()
	);
	await page.goBack();
	await page.waitForTimeout(800);
	check('Back closes Organize', !(await organizeHeading.isVisible()));
	check(
		'the card stays after Back',
		await card.getByRole('tab', { name: /Overview/ }).isVisible()
	);

	await freshPage();
	await page.goto(`${base}/projects/${launch}/organize`, { waitUntil: 'domcontentloaded' });
	organizeHeading = card.getByRole('heading', { name: 'Organize', level: 1 });
	await organizeHeading.waitFor({ timeout: 60000 }).catch(() => {});
	check('old Organize link opens it in the card', await organizeHeading.isVisible(), page.url());
	await card.getByRole('button', { name: /^(← )?PPE · Spring Launch$/ }).click();
	await page.waitForTimeout(800);
	check('"← project" closes Organize', !(await organizeHeading.isVisible()));

	// A link to an old page inside the card ("Move to…", a doc's link) opens in place.
	await page.evaluate((href) => {
		window.__ppeNoReload = true;
		const link = document.createElement('a');
		link.href = href;
		link.textContent = 'ppe old organize link';
		document.querySelector('main')?.prepend(link);
	}, `/projects/${launch}/organize`);
	await page.getByText('ppe old organize link').click();
	await organizeHeading.waitFor({ timeout: 30000 }).catch(() => {});
	check('an old Organize link inside the card opens Organize', await organizeHeading.isVisible());
	check('…without reloading the page', await page.evaluate(() => window.__ppeNoReload === true));
	await page.keyboard.press('Escape');
	await page.waitForTimeout(800);
	check('Escape closes Organize', !(await organizeHeading.isVisible()));

	// An invite link's welcome shows in the card.
	await freshPage();
	await page.goto(`${base}/projects/${launch}?joined=1`, { waitUntil: 'domcontentloaded' });
	const welcome = page.getByText('You joined PPE · Spring Launch').first();
	await welcome.waitFor({ timeout: 60000 }).catch(() => {});
	check('the invite welcome shows in the card', await welcome.isVisible());

	// Planned Organize moves are asked about before a tab, Back or Collapse drops them.
	const { data: pricing } = await admin
		.from('onto_tasks')
		.select('id')
		.eq('project_id', launch)
		.eq('title', 'Write pricing page copy')
		.maybeSingle();
	await freshPage();
	await page.goto(`${base}/projects/${launch}/organize?task=${pricing?.id}&with=${child}`, {
		waitUntil: 'domcontentloaded'
	});
	const sheet = page.getByRole('dialog', { name: 'Move to…' });
	await sheet.waitFor({ timeout: 60000 });
	await sheet.getByRole('combobox').first().selectOption({ label: 'PPE · Launch video' });
	await sheet.getByRole('button', { name: 'Add to plan' }).click();
	await page.waitForTimeout(600);
	const discardLeave = page.getByRole('button', { name: 'Discard and leave' });
	const discard = {
		isVisible: () => discardLeave.isVisible(),
		getByRole: (_role, { name }) =>
			name === 'Cancel'
				? page.getByRole('button', { name: 'Cancel', exact: true })
				: discardLeave
	};
	const heading = card.getByRole('heading', { name: 'Organize', level: 1 });

	await card.getByRole('tab', { name: /Overview/ }).click();
	await page.waitForTimeout(500);
	check('a tab asks before dropping planned moves', await discard.isVisible());
	await discard.getByRole('button', { name: 'Cancel' }).click();
	await page.waitForTimeout(400);
	check('…and Cancel keeps Organize', await heading.isVisible());

	await page.goBack();
	await page.waitForTimeout(800);
	check('Back asks before dropping planned moves', await discard.isVisible());
	await discard.getByRole('button', { name: 'Cancel' }).click();
	await page.waitForTimeout(400);
	check('…and Organize is still there', await heading.isVisible());

	// Collapse on wide screens (phones hide it); Escape on phones. Both ask first.
	if (phone) await page.keyboard.press('Escape');
	else
		await card
			.getByRole('button', { name: /Collapse/ })
			.first()
			.click();
	await page.waitForTimeout(600);
	check(
		`${phone ? 'Escape' : 'Collapse'} asks before dropping planned moves`,
		await discard.isVisible()
	);
	await shot('9-discard-plan');
	await discard.getByRole('button', { name: 'Discard and leave' }).click();
	await page.waitForTimeout(800);
	check(
		'Discard closes Organize, keeps the card',
		!(await heading.isVisible()) &&
			(await card.getByRole('tab', { name: /Overview/ }).isVisible())
	);

	await card.getByRole('tab', { name: /Nested/ }).click();
	await page.waitForTimeout(400);
	await shot('5-nested');
	check(
		'Nested projects lists the sub-project',
		await card.getByText('Launch video').first().isVisible()
	);

	await card.getByRole('tab', { name: /Knowledge base/ }).click();
	await card.getByText('Launch plan').first().waitFor({ timeout: 30000 });
	await page.waitForTimeout(400);
	await shot('6-docs');
	check('Docs shows the doc', await card.getByText('Launch plan').first().isVisible());

	await page
		.locator('body')
		.click({ position: { x: 2, y: 2 } })
		.catch(() => {});
	await page.keyboard.press('Escape');
	await page.waitForTimeout(800);
	check('Escape collapses the card back to /projects', !(await card.isVisible()), page.url());
	check('no page errors', errors.length === 0, errors.join(' | '));
} catch (error) {
	failures += 1;
	console.log(`FAIL run stopped: ${error instanceof Error ? error.message : error}`);
	await shot('error').catch(() => {});
} finally {
	await browser.close();
	if (!keep) await cleanup();
	console.log(failures ? `${failures} failed` : 'all passed');
	console.log(`screenshots: ${out}`);
	process.exit(failures ? 1 : 0);
}
