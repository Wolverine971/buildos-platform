// apps/web/scripts/unsorted-sidebar-shots.mjs
//
// The Unsorted sidebar on /projects at laptop size, as the test account, against a running web
// server and the database it points at. Free: no model calls; any background work the
// captures queue is dropped.
//
//   node apps/web/scripts/unsorted-sidebar-shots.mjs --base http://localhost:5173 --out /abs/dir
//
// Seeds two projects and three loose items, then checks and screenshots the sidebar (Unsorted,
// Recent activity, Recent chats): folded strip of icons, hover slides it out over the projects
// (tiles don't move), leaving folds it, an icon opens its section, a section header folds and
// opens it, picking a card up folds the sidebar, the keep-open button docks it beside the
// projects (and survives a reload with the open sections), the old lists under the projects
// are gone on wide screens and back on tablets. Prints PASS/FAIL per check. Cleans up unless
// --keep.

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
const out = arg('--out', '/tmp/unsorted-sidebar');
const keep = args.includes('--keep');
mkdirSync(out, { recursive: true });
const admin = createAdmin(env);
const PREFIX = 'USB · ';

const startedAt = new Date().toISOString();
const owner = await signInTestAccount({ which: 'main', base, env, admin });

async function cleanup() {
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

for (const name of ['Spring launch', 'Garage cleanout']) {
	const { data, error } = await admin
		.from('onto_projects')
		.insert({ name: `${PREFIX}${name}`, type_key: 'project.base', created_by: owner.actorId })
		.select('id')
		.single();
	if (error) throw new Error(`project ${name}: ${error.message}`);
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
	await page.goto(`${base}/projects`, { waitUntil: 'domcontentloaded', timeout: 90000 });
	await page
		.getByText(`${PREFIX}Garage cleanout`)
		.first()
		.waitFor({ state: 'attached', timeout: 45000 });
	await page.getByText(`${PREFIX}Call the printer`).first().waitFor({ state: 'attached' });
	await page.waitForTimeout(1500);

	const bottomLists = () =>
		page
			.locator('h2', { hasText: 'Recent activity' })
			.first()
			.isVisible()
			.catch(() => false);
	check('Recent activity is no longer under the projects', !(await bottomLists()));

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
	await page.locator('.sidebar button[aria-controls="side-body-activity"]').click();
	await page.waitForTimeout(500);
	await shot(page, '04b-sections');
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
	await again.goto(`${base}/projects`, { waitUntil: 'domcontentloaded', timeout: 90000 });
	await again
		.getByText(`${PREFIX}Garage cleanout`)
		.first()
		.waitFor({ state: 'attached', timeout: 45000 });
	await again.waitForTimeout(1500);
	check('pinned survives a reload', (await state(again)).mode === 'pinned');
	check(
		'open sections survive a reload',
		(await again.locator('#side-body-activity').count()) === 1 &&
			(await again.locator('#side-body-chats').count()) === 1
	);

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

	// Narrow screens keep the old Unsorted / Projects switch, no strip.
	await again.setViewportSize({ width: 820, height: 1000 });
	await again.waitForTimeout(800);
	const narrow = await again.evaluate(() => ({
		rail: getComputedStyle(document.querySelector('.home .rail')).display,
		switchRow: getComputedStyle(document.querySelector('.home .switch-row')).display
	}));
	check(
		'tablet keeps the switch, no strip',
		narrow.rail === 'none' && narrow.switchRow === 'flex'
	);
	check(
		'tablet keeps Recent activity under the projects',
		await again
			.locator('h2', { hasText: 'Recent activity' })
			.first()
			.isVisible()
			.catch(() => false)
	);
	await shot(again, '06-tablet');
	await context.close();
} finally {
	await browser.close();
	if (!keep) await cleanup();
}
console.log(failures ? `${failures} check(s) failed` : 'all checks passed');
process.exit(failures ? 1 : 0);
