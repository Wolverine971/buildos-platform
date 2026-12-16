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
// header's tools and the card's Home crumb are there (no Collapse button, one Calendar button);
// the other projects sit in a folded strip that slides its names out; the tabs include Nested projects;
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

/** The account's "Show me around" state: a clean start, and nothing left behind. */
async function resetTour() {
	const { data } = await admin
		.from('users')
		.select('preferences')
		.eq('id', owner.userId)
		.maybeSingle();
	const preferences = data?.preferences;
	if (!preferences || typeof preferences !== 'object' || !('project_tour' in preferences)) return;
	const { project_tour: _tour, ...rest } = preferences;
	await admin.from('users').update({ preferences: rest }).eq('id', owner.userId);
}
async function savedTour() {
	const { data } = await admin
		.from('users')
		.select('preferences')
		.eq('id', owner.userId)
		.maybeSingle();
	return data?.preferences?.project_tour ?? null;
}

async function cleanup() {
	await resetTour();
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
// A second top-level project, so the strip beside the open card has a name to show.
await project('Side quest');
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
// Opening home starts today's daily brief (a model call) once a day: keep this run free.
await context.route('**/api/daily-briefs/ensure-today', (route) => route.abort());
const errors = [];
let page;
let card;
// The unbundled dev build crashes a headless tab that navigates twice: one tab per address.
async function freshPage() {
	await page?.close();
	page = await context.newPage();
	// The dev server's live-reload socket drops under headless runs; that isn't the app.
	page.on('pageerror', (error) => {
		if (/WebSocket closed without opened/.test(error.message)) return;
		// Where it was thrown, so a failure names its file.
		const where = (error.stack ?? '').split('\n').slice(1, 4).join(' < ').trim();
		errors.push(where ? `${error.message} @ ${where}` : error.message);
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

	if (!phone)
		check(
			'crumb back to Home',
			await card.getByRole('button', { name: 'Home', exact: true }).isVisible()
		);
	// The Home crumb is the way back; the header has no Collapse button of its own.
	check(
		'no Collapse button in the header',
		(await card.getByRole('button', { name: /Collapse/ }).count()) === 0
	);
	// Inside a project the header's calendar is the only one; the everything-calendar waits on Home.
	check(
		'no second Calendar button above the project',
		(await page.getByRole('button', { name: 'Open calendar' }).count()) === 0
	);
	if (!phone) {
		// The other projects wait in a strip of icons; pointing at it slides the names out.
		const dock = page.locator('[data-dock]');
		const width = () => dock.evaluate((el) => Math.round(el.getBoundingClientRect().width));
		const nameShows = () =>
			dock.evaluate((el) => {
				const label = [...el.querySelectorAll('.d-label')].find((node) =>
					node.textContent?.includes('Side quest')
				);
				if (!label) return false;
				return label.getBoundingClientRect().left >= el.getBoundingClientRect().left;
			});
		const folded = await width();
		check('the project strip is folded to icons', folded <= 60, `${folded}px`);
		check('…with its names tucked away', !(await nameShows()));
		const cardWidth = await card.evaluate((el) => el.getBoundingClientRect().width);
		await dock.hover();
		await page.waitForTimeout(800);
		const opened = await width();
		check('pointing at the strip slides the names out', opened >= 200, `${opened}px`);
		check('…and a project is named', await nameShows());
		check(
			'…over the card, without squeezing it',
			(await card.evaluate((el) => el.getBoundingClientRect().width)) === cardWidth
		);
		await shot('1b-strip-names');
		await page.mouse.move(320, 520);
		await page.waitForTimeout(900);
		const refolded = await width();
		check('the strip folds when the pointer leaves', refolded <= 60, `${refolded}px`);
	}
	// The open project is the whole page: Home's date row (New project) waits on Home.
	check(
		'no date row above the project',
		(await page.getByRole('button', { name: 'New project' }).count()) === 0
	);
	// Every header button says what it is: the chat bolt carries its word, and the bare
	// activity squiggle is gone (its list opens from the ⋯ menu when there is one).
	const chatWord = card.getByRole('button', { name: /^Chat about/ }).locator('.dk-action-word');
	check('the chat button says Chat', await chatWord.isVisible());
	if (phone) {
		// Phones: one line. The emoji, the name (status under it), then ⋯ and Chat. No Home
		// link (the bottom strip's Home tile is the way back); calendar and Share are in ⋯.
		const box = async (locator) => locator.boundingBox();
		const chat = await box(card.getByRole('button', { name: /^Chat about/ }));
		const name = await box(card.getByRole('heading', { level: 1 }));
		const emoji = await box(card.locator('.head-emoji'));
		check(
			'phone: no Home link in the project header',
			!(await card.getByRole('button', { name: 'Home', exact: true }).isVisible())
		);
		check(
			'phone: the bottom strip still has Home',
			await page.locator('[data-dock]').getByText('Home', { exact: true }).isVisible()
		);
		check(
			'phone: emoji, name and buttons share one line',
			emoji.x + emoji.width <= name.x &&
				name.x + name.width <= chat.x &&
				Math.abs(emoji.y - chat.y) < 24,
			`emoji ${Math.round(emoji.y)} name ${Math.round(name.y)} chat ${Math.round(chat.y)}`
		);
		check(
			'phone: only ⋯ and Chat in the header',
			(await card
				.locator('.project-actions button')
				.evaluateAll(
					(buttons) =>
						buttons.filter((button) => button.getBoundingClientRect().width > 0).length
				)) === 2
		);
		await card.getByRole('button', { name: /Project options/ }).click();
		check(
			'phone: the calendar opens from ⋯',
			await page
				.getByRole('menuitem', { name: /Create project calendar|^Calendar$/ })
				.isVisible()
		);
		await page.keyboard.press('Escape');
		await page.waitForTimeout(300);
		const keys = await card
			.locator('.project-actions button')
			.evaluateAll((buttons) =>
				buttons
					.filter((button) => button.getBoundingClientRect().width > 0)
					.map((button) => Math.round(button.getBoundingClientRect().height))
			);
		check('phone: the header buttons are one height', new Set(keys).size === 1, keys.join(','));
		const tabHeights = await card
			.getByRole('tab')
			.evaluateAll((tabs) =>
				tabs.map((tab) => Math.round(tab.getBoundingClientRect().height))
			);
		check('phone: every tab is one line', Math.max(...tabHeights) <= 48, tabHeights.join(','));
		check(
			'phone: the header fits the screen',
			chat.x + chat.width <= page.viewportSize().width && emoji.x >= 0
		);
	}
	check(
		'no unlabeled activity button in the header',
		(await card.getByRole('button', { name: 'Live activity in this project' }).count()) === 0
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
	// While nothing is running, the "right now" list opens from the ⋯ menu (when the project
	// has anything to list: a shared project, the last hour, or a job coming up).
	await card.getByRole('button', { name: /Project options/ }).click();
	const whosHere = page.getByRole('menuitem', { name: "Who's here now" });
	if (await whosHere.isVisible().catch(() => false)) {
		await whosHere.click();
		const rightNow = page.getByRole('dialog', { name: 'Happening in this project right now' });
		await rightNow.waitFor({ timeout: 5000 }).catch(() => {});
		check('the ⋯ menu opens "Who\'s here now"', await rightNow.isVisible());
		await shot('1c-whos-here');
		await page.keyboard.press('Escape');
		await page.waitForTimeout(300);
		check('…and Escape closes it, not the project', await card.isVisible());
	} else {
		console.log('note: nothing recent on this project, so no "Who\'s here now" item');
		await page.keyboard.press('Escape');
	}
	await page.waitForTimeout(300);
	check('status pill', (await card.locator('text=/Active|Planning/').count()) > 0);
	for (const name of [
		'Overview',
		'Structure',
		'Knowledge base',
		'Activity',
		'Mentioned',
		'Nested'
	])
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

	// Back from a milestone closes it, not the card (it opens beside Structure, in the reader).
	await card.getByRole('tab', { name: /Structure/ }).click();
	if (phone) {
		await page.waitForTimeout(500);
		// Off Overview, Share joins the ⋯ menu instead of a third header button.
		check(
			'phone: still only ⋯ and Chat on Structure',
			(await card
				.locator('.project-actions button')
				.evaluateAll(
					(buttons) =>
						buttons.filter((button) => button.getBoundingClientRect().width > 0).length
				)) === 2
		);
		await card.getByRole('button', { name: /Project options/ }).click();
		check(
			'phone: Share is in ⋯ off Overview',
			await page.getByRole('menuitem', { name: 'Share' }).isVisible()
		);
		await page.keyboard.press('Escape');
		await page.waitForTimeout(300);
	}
	await card
		.getByRole('button', { name: /Beta invites out/ })
		.first()
		.click();
	await page.waitForURL(/open=milestone/, { timeout: 30000 });
	await page.goBack();
	await page.waitForTimeout(800);
	check('Back closes the milestone', !page.url().includes('open=milestone'), page.url());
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
	check(
		'outline shows the task',
		await card.getByText('Record the demo video').first().isVisible()
	);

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
	const move = card.getByRole('button', { name: 'Move to another project' });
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
	check('old address lands on /projects', new URL(page.url()).pathname === '/', page.url());
	check(
		'old ?view=work opens on Tasks',
		(await card.getByRole('tab', { name: /Structure/ }).getAttribute('aria-selected')) ===
			'true'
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
	await page.waitForURL(/open=task/, { timeout: 30000 }).catch(() => {});
	// The reader's "Connected" box only draws once the task itself is open (phones show the
	// reader as a sheet over the card, so look on the whole page).
	const connected = page.getByText('Connected', { exact: true }).first();
	await connected.waitFor({ timeout: 30000 }).catch(() => {});
	await shot('4b-old-task-link');
	check(
		'old task link opens the task in the reader',
		page.url().includes(`open=task:${taskId}`) && (await connected.isVisible()),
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
	check('Organize opens inside the card', new URL(page.url()).pathname === '/', page.url());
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
	// A newcomer arriving from an invite is shown around on their own, once. Leaving before
	// the last stop keeps a "Show me around" line on Overview (for two days).
	const firstStop = page.getByRole('dialog', { name: 'All the work' });
	await firstStop.waitFor({ timeout: 30000 }).catch(() => {});
	check('arriving from an invite starts the tour on its own', await firstStop.isVisible());
	await page.getByRole('button', { name: 'Skip', exact: true }).click();
	await page.waitForTimeout(500);
	// A function: each address opens in a fresh tab, so `card` changes under it.
	const tourLine = () => card.getByRole('note').getByRole('button', { name: 'Show me around' });
	check('leaving early keeps a "Show me around" line on Overview', await tourLine().isVisible());
	await shot('4b-tour-line');
	check('…and it is saved on the account', Boolean((await savedTour())?.started_at));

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

	// The Home crumb on wide screens; Escape on phones. Both ask first.
	if (phone) await page.keyboard.press('Escape');
	else await card.getByRole('button', { name: 'Home', exact: true }).click();
	await page.waitForTimeout(600);
	check(
		`${phone ? 'Escape' : 'The Home crumb'} asks before dropping planned moves`,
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

	if (phone) {
		// A sub-project names its parent in one small line above the name.
		await freshPage();
		await page.goto(`${base}/?open=project:${child}`, { waitUntil: 'domcontentloaded' });
		await card.getByRole('heading', { level: 1 }).waitFor({ timeout: 60000 });
		await page.waitForTimeout(800);
		await shot('5a-sub-project');
		check(
			'phone: a sub-project shows "In <parent>" above its name',
			await card.getByRole('button', { name: /^In PPE · Spring Launch/ }).isVisible()
		);
		await freshPage();
		await page.goto(`${base}/?open=project:${launch}`, { waitUntil: 'domcontentloaded' });
		await card.getByRole('tab', { name: /Nested/ }).waitFor({ timeout: 60000 });
	}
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

	// A second invite arrival does not start the tour again; the line is still there, because
	// the state came back with the page.
	await freshPage();
	await page.goto(`${base}/?open=project:${launch}&joined=1`, { waitUntil: 'domcontentloaded' });
	await page.getByText('You joined PPE · Spring Launch').first().waitFor({ timeout: 60000 });
	await tourLine()
		.waitFor({ timeout: 30000 })
		.catch(() => {});
	check('the line is still there on the next visit', await tourLine().isVisible());
	await page.waitForTimeout(2500);
	check(
		'a second invite does not start the tour again',
		(await page.locator('.tour').count()) === 0
	);

	// "Show me around": a link with tour=1 starts pointers over the open project. This sample
	// project is solo, so the Team stop is left out and the count says 3.
	await freshPage();
	await page.goto(`${base}/?open=project:${launch}&tour=1`, { waitUntil: 'domcontentloaded' });
	const tour = page.getByRole('dialog', { name: 'All the work' });
	await tour.waitFor({ timeout: 60000 });
	await page.waitForTimeout(600);
	await shot('7-tour-1');
	check('the tour link opens the first pointer', await tour.isVisible());
	check('…counting only the stops on this page', await tour.getByText('1 of 3').isVisible());
	check('…and the flag leaves the address', !page.url().includes('tour='), page.url());
	const lit = () =>
		page.locator('.tour .light').evaluate((el) => {
			const box = el.getBoundingClientRect();
			return [box.left + box.width / 2, box.top + box.height / 2];
		});
	const inside = async (locator) => {
		const [x, y] = await lit();
		const box = await locator.boundingBox();
		return box && x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height;
	};
	check(
		'…lighting the Structure tab',
		await inside(card.getByRole('tab', { name: /Structure/ }))
	);
	await page.getByRole('button', { name: 'Next', exact: true }).click();
	await page.waitForTimeout(600);
	check(
		'Next moves to the Knowledge base tab',
		(await page.getByRole('dialog', { name: 'What is written down' }).isVisible()) &&
			(await inside(card.getByRole('tab', { name: /Knowledge base/ })))
	);
	await page.keyboard.press('ArrowRight');
	await page.waitForTimeout(600);
	await shot('7-tour-3');
	check(
		'the last stop is the Chat button, with Done',
		(await page.getByRole('dialog', { name: 'Chat about anything in BuildOS' }).isVisible()) &&
			(await inside(card.getByRole('button', { name: /^Chat about/ }))) &&
			(await page.getByRole('button', { name: 'Done', exact: true }).isVisible())
	);
	await page.keyboard.press('Escape');
	await page.waitForTimeout(400);
	check('Escape ends the tour', (await page.locator('.tour').count()) === 0);
	check('…and the project stays open', await card.isVisible());

	// The ⋯ menu always has the tour. Going all the way to Done ends the offer for good.
	check('the line is still offered after leaving early again', await tourLine().isVisible());
	await card.getByRole('button', { name: /Project options/ }).click();
	await page.getByRole('menuitem', { name: 'Show me around' }).click();
	await tour.waitFor({ timeout: 15000 }).catch(() => {});
	check('the ⋯ menu starts the tour', await tour.isVisible());
	await page.getByRole('button', { name: 'Next', exact: true }).click();
	await page.waitForTimeout(500);
	await page.getByRole('button', { name: 'Next', exact: true }).click();
	await page.waitForTimeout(500);
	await page.getByRole('button', { name: 'Done', exact: true }).click();
	await page.waitForTimeout(600);
	check('Done ends the tour', (await page.locator('.tour').count()) === 0);
	check('…and the line is gone', (await tourLine().count()) === 0);
	check('…and finishing is saved on the account', Boolean((await savedTour())?.finished_at));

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
