// apps/web/scripts/workspace-sidebar-shots.mjs
//
// Home (the app at the bare address) and its sidebar, as the test account, against a running
// web server and the database it points at. Free: no model calls; any background work the
// captures queue is dropped. (Opening home starts the account's daily brief once a day; see
// AGENT_GOTCHAS.)
//
//   node apps/web/scripts/workspace-sidebar-shots.mjs --base http://localhost:5173 --out /abs/dir
//
// Seeds two projects, three loose items and a day (a finished event, one coming up, tasks due
// today and this week), then checks and screenshots:
//   - Today, the top section: Earlier, the Now line, the rest of today, Coming up; ticking a
//     task; opening one in its project; the sun on the folded strip with the next time under it.
//   - The sidebar itself (Today, Unsorted, Recent chats): folded strip of icons, hover slides it
//     out over the projects (tiles don't move), leaving folds it, an icon opens its section, a
//     section header folds and opens it, picking a card up folds the sidebar, the keep-open
//     button docks it (and survives a reload with the open sections).
//   - One address: signed in, the bare address is the app; signed out, the marketing page.
//     /today and /projects forward home; the top bar has no Today or Workspace link.
//   - Phones: Today is a side of the Today / Unsorted / Projects switch.
// Prints PASS/FAIL per check. Cleans up unless --keep.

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
const base = arg('--base', 'http://localhost:5190');
const out = arg('--out', '/tmp/workspace-sidebar');
const keep = args.includes('--keep');
mkdirSync(out, { recursive: true });
const admin = createAdmin(env);
const PREFIX = 'USB · ';

const startedAt = new Date().toISOString();
const owner = await signInTestAccount({ which: 'main', base, env, admin });

async function cleanup() {
	await admin
		.from('onto_events')
		.delete()
		.like('title', `${PREFIX}%`)
		.eq('created_by', owner.actorId);
	for (const table of ['onto_documents', 'onto_tasks']) {
		await admin
			.from(table)
			.delete()
			.like('title', `${PREFIX}%`)
			.eq('created_by', owner.actorId);
	}
	await admin
		.from('onto_projects')
		.delete()
		.like('name', `${PREFIX}%`)
		.eq('created_by', owner.actorId);
}
await cleanup();

const projectIds = {};
for (const name of ['Spring launch', 'Garage cleanout']) {
	const { data, error } = await admin
		.from('onto_projects')
		.insert({ name: `${PREFIX}${name}`, type_key: 'project.base', created_by: owner.actorId })
		.select('id')
		.single();
	if (error) throw new Error(`project ${name}: ${error.message}`);
	projectIds[name] = data.id;
	await admin
		.from('onto_project_members')
		.upsert(
			{ project_id: data.id, actor_id: owner.actorId, role_key: 'owner', access: 'admin' },
			{ onConflict: 'project_id,actor_id' }
		);
}
for (const [kind, text] of [
	['note', `${PREFIX}Idea: a weekly check-in email that shows what moved`],
	['task', `${PREFIX}Call the printer about the flyers`],
	['note', `${PREFIX}Notes from the coffee chat about pricing tiers`]
]) {
	const saved = await owner.call('POST', '/api/workspace/capture', { kind, text, source: 'web' });
	if (saved.status !== 201) console.log(`capture failed: ${saved.status}`);
}

// A day to show: one event already over, one still ahead, tasks due today and this week, and
// one in progress. Times hang off the clock so "ahead" is always ahead.
const HOUR = 60 * 60 * 1000;
const nowMs = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const endOfDay = (days) => {
	const d = new Date();
	return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, 23, 59, 59).toISOString();
};
// The finished event has to be today's: just after midnight, "three hours ago" was yesterday.
const dayStart = new Date();
dayStart.setHours(0, 0, 0, 0);
const pastStart = Math.max(nowMs - 3 * HOUR, dayStart.getTime() + 60 * 1000);
const pastEnd = pastStart + Math.min(HOUR / 2, (nowMs - pastStart) / 2);
const launch = projectIds['Spring launch'];
const { data: seededTasks, error: taskError } = await admin
	.from('onto_tasks')
	.insert(
		[
			{ title: `${PREFIX}Fix the invite email`, due_at: endOfDay(0) },
			{ title: `${PREFIX}Send the teaser to Phil`, due_at: endOfDay(0) },
			{ title: `${PREFIX}Draft the pricing page`, state_key: 'in_progress' },
			{ title: `${PREFIX}Book the venue`, due_at: endOfDay(1) },
			{ title: `${PREFIX}Print the flyers`, due_at: endOfDay(3) }
		].map((task) => ({
			state_key: 'todo',
			due_at: null,
			...task,
			project_id: launch,
			created_by: owner.actorId
		}))
	)
	.select('id, title');
if (taskError) throw new Error(`tasks: ${taskError.message}`);
const { error: eventError } = await admin.from('onto_events').insert(
	[
		{
			title: `${PREFIX}Morning standup`,
			start_at: iso(pastStart),
			end_at: iso(pastEnd)
		},
		{
			title: `${PREFIX}Call with the printer`,
			start_at: iso(nowMs + HOUR),
			end_at: iso(nowMs + 1.5 * HOUR)
		},
		{
			title: `${PREFIX}Launch review`,
			start_at: iso(nowMs + 24 * HOUR),
			end_at: iso(nowMs + 25 * HOUR)
		}
	].map((event) => ({
		...event,
		project_id: launch,
		owner_entity_type: 'project',
		owner_entity_id: launch,
		type_key: 'event.general',
		created_by: owner.actorId
	}))
);
if (eventError) throw new Error(`events: ${eventError.message}`);
// A change made through the app, so "Earlier" has something a person did.
const teaser = seededTasks.find((task) => task.title.endsWith('Send the teaser to Phil'));
const renamed = await owner.call('PATCH', `/api/onto/tasks/${teaser.id}`, {
	description: 'Phil wants the short cut, under 30 seconds.'
});
if (renamed.status !== 200) console.log(`task edit failed: ${renamed.status}`);
await dropQueuedJobs(admin, owner.userId, startedAt);

const { chromium } = await import('@playwright/test');
const browser = await chromium.launch({ args: ['--js-flags=--max-old-space-size=4096'] });
let failures = 0;
const check = (label, ok, detail = '') => {
	if (!ok) failures++;
	console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` (${detail})` : ''}`);
};

async function freshPage() {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	await context.addCookies(
		owner.cookie.split('; ').map((pair) => {
			const i = pair.indexOf('=');
			return { name: pair.slice(0, i), value: pair.slice(i + 1), url: base };
		})
	);
	const page = await context.newPage();
	page.on('pageerror', (error) => console.log(`page error: ${error.message}`));
	page.on('load', () => {
		page.getByRole('button', { name: 'Necessary only' })
			.click({ timeout: 20000 })
			.catch(() => {});
	});
	return page;
}

const state = (page) =>
	page.evaluate(() => {
		const home = document.querySelector('.home');
		const body = document.querySelector('.home .dock .body');
		const rail = document.querySelector('.home .rail');
		const tile = document.querySelector('.tiles-col .grid-tiles a, .tiles-col .rows li');
		const b = body?.getBoundingClientRect();
		return {
			mode: home?.getAttribute('data-side'),
			bodyVisible: body ? getComputedStyle(body).visibility : null,
			bodyLeft: b ? Math.round(b.left) : null,
			bodyWidth: b ? Math.round(b.width) : null,
			bodyBottom: b ? Math.round(b.bottom) : null,
			screenBottom: window.innerHeight,
			railLeft: Math.round(rail?.getBoundingClientRect().left ?? -1),
			railHeight: Math.round(rail?.getBoundingClientRect().height ?? -1),
			tileLeft: Math.round(tile?.getBoundingClientRect().left ?? -1)
		};
	});

const shot = async (page, name) => {
	await page.screenshot({ path: `${out}/${name}.png` });
	console.log(`saved ${out}/${name}.png`);
};

try {
	const page = await freshPage();
	await page.goto(`${base}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
	await page
		.getByText(`${PREFIX}Garage cleanout`)
		.first()
		.waitFor({ state: 'attached', timeout: 45000 });
	await page.getByText(`${PREFIX}Call the printer`).first().waitFor({ state: 'attached' });
	await page.waitForTimeout(1500);

	check(
		'Recent activity is gone (it became Today’s Earlier)',
		(await page.getByText('Recent activity', { exact: true }).count()) === 0
	);
	check(
		'the top bar has no Today or Workspace link (the logo is the way home)',
		(await page
			.locator('nav a[href="/today"], header a[href="/today"], nav a[href="/projects"]')
			.count()) === 0 && (await page.locator('nav a[href="/"]').count()) >= 1
	);
	const sun = page.locator('.home .rail button').first();
	const sunLabel = (await sun.getAttribute('aria-label')) ?? '';
	check(
		'the strip leads with Today and the time of the next thing',
		/^Today, next at \d/.test(sunLabel),
		sunLabel
	);

	const folded = await state(page);
	check('starts folded', folded.mode === 'folded' && folded.bodyVisible === 'hidden');
	check('strip is a slim column', folded.railHeight > 150, `height ${folded.railHeight}`);
	await shot(page, '01-folded');

	await page.locator('.home .rail').hover();
	await page.waitForTimeout(500);
	const peek = await state(page);
	check('hover slides the list out', peek.mode === 'peek' && peek.bodyVisible === 'visible');
	check(
		'tiles stay put under it',
		peek.tileLeft === folded.tileLeft,
		`${folded.tileLeft} → ${peek.tileLeft}`
	);
	check('list overlaps the tiles', peek.bodyLeft + peek.bodyWidth > peek.tileLeft);
	await shot(page, '02-hover-open');

	// ---------- Today, the top section ----------
	const today = page.locator('#side-body-today');
	const sectionOrder = await page
		.locator('.sidebar [data-side-section]')
		.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-side-section')));
	check(
		'sections are Today, Unsorted, Recent chats',
		sectionOrder.join(',') === 'today,unsorted,chats',
		sectionOrder.join(',')
	);
	const lineOrder = await today.evaluate((root) => {
		const top = (selector) =>
			root.querySelector(selector)?.getBoundingClientRect().top ?? Number.NaN;
		return {
			earlier: top('section[aria-label="Earlier"]'),
			now: top('.now'),
			rest: top('section[aria-label="The rest of today"]'),
			coming: top('section[aria-label="Coming up"]')
		};
	});
	check(
		'the day reads Earlier, Now, the rest of today, Coming up',
		lineOrder.earlier < lineOrder.now &&
			lineOrder.now < lineOrder.rest &&
			lineOrder.rest < lineOrder.coming,
		JSON.stringify(lineOrder)
	);
	const inSection = (label, text) =>
		today.locator(`section[aria-label="${label}"]`).getByText(`${PREFIX}${text}`).count();
	await shot(page, '02a-today');
	// Earlier keeps the newest few in view; the rest (a busy test account has many) open up.
	const moreEarlier = today.getByRole('button', { name: /more from earlier/ });
	if (await moreEarlier.count()) await moreEarlier.click();
	await page.waitForTimeout(400);
	check('a finished event is in Earlier', (await inSection('Earlier', 'Morning standup')) === 1);
	check(
		'a change made today is in Earlier',
		(await inSection('Earlier', 'Send the teaser to Phil')) >= 1
	);
	check(
		'the event still ahead is below the Now line',
		(await inSection('The rest of today', 'Call with the printer')) === 1 &&
			(await inSection('Earlier', 'Call with the printer')) === 0
	);
	check(
		'tasks due today and in progress are on the day',
		(await inSection('The rest of today', 'Fix the invite email')) === 1 &&
			(await inSection('The rest of today', 'Draft the pricing page')) === 1
	);
	// Start here: the one best next thing, lifted out of the list (not shown twice).
	const start = today.locator('.start');
	const startTitle = async () => ((await start.locator('.title').textContent()) ?? '').trim();
	const firstPick = await startTitle();
	check(
		'Start here sits right under the Now line with one pick and why',
		(await start.count()) === 1 &&
			(await start.getByText('Start here', { exact: true }).count()) === 1 &&
			firstPick.length > 0 &&
			((await start.locator('.sub').textContent()) ?? '').trim().length > 0,
		firstPick
	);
	const startPlace = await today.evaluate((root) => ({
		now: root.querySelector('.now')?.getBoundingClientRect().top ?? Number.NaN,
		start: root.querySelector('.start')?.getBoundingClientRect().top ?? Number.NaN,
		firstRow:
			root
				.querySelector('section[aria-label="The rest of today"] ul.rows')
				?.getBoundingClientRect().top ?? Number.NaN
	}));
	check(
		'Start here is above the rest of the day',
		startPlace.now < startPlace.start && startPlace.start < startPlace.firstRow,
		JSON.stringify(startPlace)
	);
	check(
		'the Start here task is not repeated in the list below',
		(await today
			.locator('section[aria-label="The rest of today"] .title')
			.filter({ hasText: firstPick })
			.count()) === 1
	);
	await shot(page, '02a1-start-here');
	const skip = start.getByRole('button', { name: /Skip/ });
	if (await skip.count()) {
		await skip.click();
		await page.waitForTimeout(300);
		const secondPick = await startTitle();
		check('Skip moves to the next pick', secondPick !== firstPick, secondPick);
		check(
			'the skipped task goes back into the list, still once',
			(await today
				.locator('section[aria-label="The rest of today"] .title')
				.filter({ hasText: firstPick })
				.count()) === 1
		);
	} else {
		check('Skip moves to the next pick', false, 'no Skip button (only one pick?)');
	}
	check(
		'tomorrow is in Coming up, with its event and what is due',
		(await today.locator('section[aria-label="Coming up"]').getByText('Tomorrow').count()) ===
			1 &&
			(await today.locator('section[aria-label="Coming up"]').getByText('1 due').count()) >= 1
	);
	check('the brief line is on the day', (await today.getByText(/brief/i).count()) >= 1);

	// Tomorrow opens in place.
	await today.locator('section[aria-label="Coming up"] button.day').first().click();
	await page.waitForTimeout(300);
	check(
		'a coming day opens to its items',
		(await inSection('Coming up', 'Launch review')) === 1 &&
			(await inSection('Coming up', 'Book the venue')) === 1
	);
	await shot(page, '02a2-coming-up-open');

	// Ticking a task strikes it through where it sits; ticking again undoes it.
	const tick = today.getByRole('button', { name: `Mark done: ${PREFIX}Fix the invite email` });
	await tick.click();
	await page.waitForTimeout(900);
	const { data: doneRow } = await admin
		.from('onto_tasks')
		.select('state_key')
		.like('title', `${PREFIX}Fix the invite email`)
		.single();
	check('ticking a task marks it done', doneRow?.state_key === 'done', doneRow?.state_key);
	check(
		'the done task stays on the day, struck through',
		(await today.locator('.title.struck', { hasText: 'Fix the invite email' }).count()) === 1
	);
	await today
		.getByRole('button', { name: `Mark not done: ${PREFIX}Fix the invite email` })
		.click();
	await page.waitForTimeout(900);
	const { data: undoneRow } = await admin
		.from('onto_tasks')
		.select('state_key')
		.like('title', `${PREFIX}Fix the invite email`)
		.single();
	check('ticking again undoes it', undoneRow?.state_key !== 'done', undoneRow?.state_key);

	// Moving into the list keeps it out; leaving folds it.
	await page.getByText(`${PREFIX}Call the printer`).first().hover();
	await page.waitForTimeout(400);
	check('stays out while the pointer is on the list', (await state(page)).mode === 'peek');
	await page.mouse.move(1300, 700);
	await page.waitForTimeout(700);
	check('leaving folds it', (await state(page)).mode === 'folded');

	// The chats icon slides the sidebar out with Recent chats open.
	await page.getByRole('button', { name: 'Recent chats', exact: true }).first().click();
	await page.waitForTimeout(700);
	const chatsHeader = page.locator('.sidebar button[aria-controls="side-body-chats"]');
	check(
		'chats icon opens Recent chats in the sidebar',
		(await state(page)).mode === 'peek' &&
			(await chatsHeader.getAttribute('aria-expanded')) === 'true' &&
			(await page.locator('#side-body-chats a').count()) > 0
	);
	const chatsOpen = await state(page);
	check(
		'slide-out fits on screen',
		chatsOpen.bodyBottom <= chatsOpen.screenBottom,
		`bottom ${chatsOpen.bodyBottom} of ${chatsOpen.screenBottom}`
	);
	await shot(page, '02b-chats-open');
	await page.mouse.move(1300, 700);
	await page.waitForTimeout(700);

	// Picking a card up folds the list so the projects can take the drop.
	await page.locator('.home .rail').hover();
	await page.waitForTimeout(500);
	const card = page.getByText(`${PREFIX}Call the printer`).first();
	const box = await card.boundingBox();
	await page.mouse.move(box.x + 20, box.y + box.height / 2);
	await page.mouse.down();
	await page.mouse.move(box.x + 60, box.y + 40, { steps: 6 });
	await page.mouse.move(box.x + 500, box.y + 60, { steps: 10 });
	await page.waitForTimeout(500);
	const dragging = await state(page);
	check('picking a card up folds the list', dragging.mode === 'folded', dragging.mode);
	await shot(page, '03-dragging');
	await page.keyboard.press('Escape');
	await page.mouse.up();
	await page.waitForTimeout(600);
	// A drop on the page background may open a confirm; close anything open.
	await page.keyboard.press('Escape');
	await page.mouse.move(1300, 700);
	await page.waitForTimeout(700);

	await page.locator('.home .rail .pin').click();
	await page.waitForTimeout(600);
	const pinned = await state(page);
	check(
		'keep-open button docks it',
		pinned.mode === 'pinned' && pinned.bodyVisible === 'visible'
	);
	check(
		'pinned list pushes the tiles over',
		pinned.tileLeft >= pinned.bodyLeft + pinned.bodyWidth,
		`tile ${pinned.tileLeft}, list ends ${pinned.bodyLeft + pinned.bodyWidth}`
	);
	await page.mouse.move(1300, 700);
	await page.waitForTimeout(500);
	check('pinned stays open after leaving', (await state(page)).mode === 'pinned');
	await shot(page, '04-pinned');

	// A section header folds its section to one line and opens it again.
	const unsortedHeader = page.locator('.sidebar button[aria-controls="side-body-unsorted"]');
	await unsortedHeader.click();
	await page.waitForTimeout(400);
	check(
		'Unsorted header folds the list',
		(await page.locator('#side-body-unsorted').count()) === 0 &&
			(await unsortedHeader.getAttribute('aria-expanded')) === 'false'
	);
	const todayHeader = page.locator('.sidebar button[aria-controls="side-body-today"]');
	await todayHeader.click();
	await page.waitForTimeout(500);
	check(
		'Today folds to one line that says what is next',
		(await page.locator('#side-body-today').count()) === 0 &&
			/Next: \d/.test((await todayHeader.innerText()) ?? ''),
		(await todayHeader.innerText()).replace(/\s+/g, ' ')
	);
	await shot(page, '04b-sections');
	await page.locator('.sidebar button[aria-controls="side-body-chats"]').click();
	await page.waitForTimeout(300);
	await unsortedHeader.click();
	await page.waitForTimeout(400);
	check(
		'Unsorted header opens it again',
		(await page.locator('#side-body-unsorted').count()) === 1
	);

	// A second navigation in one dev-build tab can crash Chromium: reload in a new tab, after
	// closing the first (two dev-build tabs at once can crash it too).
	const context = page.context();
	await page.close();
	const again = await context.newPage();
	again.on('pageerror', (error) => console.log(`page error: ${error.message}`));
	await again.goto(`${base}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
	await again
		.getByText(`${PREFIX}Garage cleanout`)
		.first()
		.waitFor({ state: 'attached', timeout: 45000 });
	await again.waitForTimeout(1500);
	check('pinned survives a reload', (await state(again)).mode === 'pinned');
	check(
		'open and folded sections survive a reload',
		(await again.locator('#side-body-today').count()) === 0 &&
			(await again.locator('#side-body-unsorted').count()) === 1
	);
	await again.locator('.sidebar button[aria-controls="side-body-today"]').click();
	await again.waitForTimeout(400);

	// A task on the day opens in its project's card, with the task in the reader.
	await again
		.locator('#side-body-today section[aria-label="The rest of today"] button.open', {
			hasText: 'Draft the pricing page'
		})
		.click();
	await again.waitForTimeout(2500);
	check(
		'a task on the day opens in its project',
		(await again.getByRole('heading', { name: `${PREFIX}Draft the pricing page` }).count()) >=
			1 || (await again.getByText(`${PREFIX}Draft the pricing page`).count()) >= 1,
		again.url()
	);
	await shot(again, '04c-task-open');
	await again.keyboard.press('Escape');
	await again.waitForTimeout(600);
	if (!(await again.locator('.home').isVisible())) {
		await again.goBack();
		await again.waitForTimeout(1200);
	}
	if (!(await again.locator('.home').isVisible())) {
		await again.goBack();
		await again.waitForTimeout(1200);
	}

	await again.locator('.home .rail .pin').click();
	await again.mouse.move(1300, 700);
	await again.waitForTimeout(600);
	check('clicking again folds it', (await state(again)).mode === 'folded');

	// Keyboard: Tab onto the strip opens it; Escape folds it.
	await again.locator('.home .rail button').first().focus();
	await again.keyboard.press('Shift+Tab');
	await again.keyboard.press('Tab');
	await again.waitForTimeout(500);
	check('keyboard focus on the strip opens the list', (await state(again)).mode === 'peek');
	await shot(again, '05-keyboard-open');
	await again.keyboard.press('Escape');
	await again.waitForTimeout(500);
	check('Escape folds it', (await state(again)).mode === 'folded');

	// Narrow screens get a Today / Unsorted / Projects switch, no strip.
	await again.setViewportSize({ width: 820, height: 1000 });
	await again.waitForTimeout(800);
	const narrow = await again.evaluate(() => ({
		rail: getComputedStyle(document.querySelector('.home .rail')).display,
		switchRow: getComputedStyle(document.querySelector('.home .switch-row')).display,
		sides: [...document.querySelectorAll('.home .switch-row .ink-seg button')].map((b) =>
			b.textContent.trim().replace(/\s*\d+$/, '')
		)
	}));
	check('tablet has the switch, no strip', narrow.rail === 'none' && narrow.switchRow === 'flex');
	check(
		'the switch is Today, Unsorted, Projects',
		narrow.sides.join(',') === 'Today,Unsorted,Projects',
		narrow.sides.join(',')
	);
	check(
		'tablet keeps Recent chats under the projects, and no Recent activity',
		(await again.getByText('Recent activity', { exact: true }).count()) === 0 &&
			(await again.locator('h2', { hasText: 'Recent chats' }).count()) === 1
	);
	await shot(again, '06-tablet');
	await context.close();

	// ---------- The old Today page ----------
	const forwardContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	await forwardContext.addCookies(
		owner.cookie.split('; ').map((pair) => {
			const i = pair.indexOf('=');
			return { name: pair.slice(0, i), value: pair.slice(i + 1), url: base };
		})
	);
	const hop = async (path) => {
		const response = await forwardContext.request.get(`${base}${path}`, { maxRedirects: 0 });
		return { status: response.status(), to: response.headers().location, response };
	};
	const oldToday = await hop('/today?open=agent-chat');
	check(
		'/today forwards on and keeps what it carried',
		oldToday.status === 307 && oldToday.to === '/projects?open=agent-chat',
		`${oldToday.status} ${oldToday.to}`
	);
	const old = await hop('/projects?open=agent-chat');
	check(
		'/projects (the old address) forwards a signed-in person home, link kept',
		old.status === 307 && old.to === '/?open=agent-chat',
		`${old.status} ${old.to}`
	);
	const root = await hop('/');
	const rootHtml = await root.response.text();
	check(
		'signed in, the bare address is the app itself (no redirect), marked for the installed app',
		root.status === 200 &&
			root.response.headers()['x-buildos-home'] === 'app' &&
			rootHtml.includes('<title>BuildOS</title>'),
		`${root.status} marker=${root.response.headers()['x-buildos-home']}`
	);

	const signedOut = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const publicRoot = await signedOut.request.get(`${base}/`, { maxRedirects: 0 });
	const publicHtml = await publicRoot.text();
	check(
		'signed out, the same address is the marketing homepage, unmarked',
		publicRoot.status() === 200 &&
			publicRoot.headers()['x-buildos-home'] === undefined &&
			publicHtml.includes('A project workspace you can talk to'),
		`${publicRoot.status()} marker=${publicRoot.headers()['x-buildos-home']}`
	);
	const publicDeep = await signedOut.request.get(`${base}/?open=task:abc`, { maxRedirects: 0 });
	check(
		'signed out, a link into the app asks them to sign in and remembers the link',
		publicDeep.status() === 303 &&
			publicDeep.headers().location === '/auth/login?redirect=%2F%3Fopen%3Dtask%3Aabc',
		`${publicDeep.status()} ${publicDeep.headers().location}`
	);
	const publicOld = await signedOut.request.get(`${base}/projects`, { maxRedirects: 0 });
	check(
		'signed out, /projects asks them to sign in (not the marketing page)',
		publicOld.status() === 303 &&
			(publicOld.headers().location ?? '').startsWith('/auth/login?redirect='),
		`${publicOld.status()} ${publicOld.headers().location}`
	);
	await signedOut.close();
	await forwardContext.close();

	// ---------- Evening: close out the day ----------
	// The browser's clock is set to 6:30pm on the account's clock; the line shows from 5pm.
	const { data: profile } = await admin
		.from('users')
		.select('timezone')
		.eq('id', owner.userId)
		.single();
	const zone = profile?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
	const hourIn = (ms) =>
		Number(
			new Intl.DateTimeFormat('en-US', {
				timeZone: zone,
				hour: 'numeric',
				hourCycle: 'h23'
			}).format(new Date(ms))
		);
	let evening = Date.now();
	while (hourIn(evening) !== 18) evening += 15 * 60 * 1000;
	const eveningContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	await eveningContext.addCookies(
		owner.cookie.split('; ').map((pair) => {
			const i = pair.indexOf('=');
			return { name: pair.slice(0, i), value: pair.slice(i + 1), url: base };
		})
	);
	const night = await eveningContext.newPage();
	night.on('pageerror', (error) => console.log(`page error: ${error.message}`));
	await night.clock.setFixedTime(new Date(evening + 30 * 60 * 1000));
	await night.goto(`${base}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
	await night
		.getByText(`${PREFIX}Garage cleanout`)
		.first()
		.waitFor({ state: 'attached', timeout: 45000 });
	await night.waitForTimeout(1500);
	await night.locator('.home .rail button').first().click();
	const nightToday = night.locator('#side-body-today');
	await nightToday.waitFor({ state: 'visible', timeout: 15000 });
	const closeLine = nightToday.locator('.closeout');
	await closeLine.waitFor({ state: 'visible', timeout: 15000 }).catch(() => undefined);
	check(
		'from 5pm, today ends with "Close out the day" and how many to check off',
		(await closeLine.count()) === 1 &&
			/Close out the day/.test((await closeLine.textContent()) ?? '') &&
			/\d thing/.test((await closeLine.textContent()) ?? ''),
		((await closeLine.textContent().catch(() => '')) ?? '').trim()
	);
	await closeLine.scrollIntoViewIfNeeded().catch(() => undefined);
	await shot(night, '08-close-out-line');
	await closeLine.click();
	const closeWindow = night.getByRole('dialog', { name: 'Close out the day' });
	await closeWindow.waitFor({ state: 'visible', timeout: 15000 }).catch(() => undefined);
	await night.waitForTimeout(1200);
	check(
		'the line opens the check: what BuildOS saw, then did-these-happen for a few picks',
		(await closeWindow.getByText('What BuildOS saw today').count()) === 1 &&
			(await closeWindow.getByText('Did these happen?').count()) === 1 &&
			(await closeWindow.getByRole('button', { name: 'Not today' }).count()) >= 1 &&
			(await closeWindow.getByRole('button', { name: 'Not today' }).count()) <= 3
	);
	await shot(night, '09-close-out-window');
	// "Not today" changes nothing in the account; it only answers the check.
	await closeWindow.getByRole('button', { name: 'Not today' }).first().click();
	await closeWindow.getByRole('button', { name: /^Apply/ }).click();
	await night.waitForTimeout(1200);
	check(
		'applying says what was updated',
		(await closeWindow.getByText(/Updated 0 things/).count()) === 1
	);
	await night.keyboard.press('Escape');
	await night.waitForTimeout(600);
	check(
		'once done, the close-out line is gone for the day',
		(await nightToday.locator('.closeout').count()) === 0
	);
	await eveningContext.close();

	// ---------- Phones ----------
	const { devices } = await import('@playwright/test');
	const phoneContext = await browser.newContext({ ...devices['iPhone 14'] });
	await phoneContext.addCookies(
		owner.cookie.split('; ').map((pair) => {
			const i = pair.indexOf('=');
			return { name: pair.slice(0, i), value: pair.slice(i + 1), url: base };
		})
	);
	const phone = await phoneContext.newPage();
	phone.on('pageerror', (error) => console.log(`page error: ${error.message}`));
	phone.on('load', () => {
		phone
			.getByRole('button', { name: 'Necessary only' })
			.click({ timeout: 20000 })
			.catch(() => {});
	});
	await phone.goto(`${base}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
	await phone
		.locator('.today section[aria-label="Coming up"]')
		.first()
		.waitFor({ state: 'visible', timeout: 45000 });
	await phone.waitForTimeout(1500);
	const phoneState = await phone.evaluate(() => ({
		pressed: [...document.querySelectorAll('.home .switch-row .ink-seg button')]
			.filter((b) => b.getAttribute('aria-pressed') === 'true')
			.map((b) => b.textContent.trim()),
		todays: document.querySelectorAll('.today').length,
		tilesShown: getComputedStyle(document.querySelector('.tiles-col')).display !== 'none',
		overflow: document.documentElement.scrollWidth - window.innerWidth
	}));
	check(
		'a phone opens on Today',
		phoneState.pressed.join(',') === 'Today' && !phoneState.tilesShown,
		JSON.stringify(phoneState)
	);
	check('the day is drawn once', phoneState.todays === 1, String(phoneState.todays));
	check(
		'nothing spills past the phone’s edge',
		phoneState.overflow <= 0,
		String(phoneState.overflow)
	);
	await phone.screenshot({ path: `${out}/07-phone-today.png` });
	console.log(`saved ${out}/07-phone-today.png`);
	await phone.getByRole('button', { name: /^Projects/ }).click();
	await phone.waitForTimeout(600);
	check(
		'Projects is one tap away',
		await phone.evaluate(
			() => getComputedStyle(document.querySelector('.tiles-col')).display !== 'none'
		)
	);
	await phone.screenshot({ path: `${out}/08-phone-projects.png` });
	console.log(`saved ${out}/08-phone-projects.png`);
	await phoneContext.close();
} finally {
	await browser.close();
	if (!keep) await cleanup();
}
console.log(failures ? `${failures} check(s) failed` : 'all checks passed');
process.exit(failures ? 1 : 0);
