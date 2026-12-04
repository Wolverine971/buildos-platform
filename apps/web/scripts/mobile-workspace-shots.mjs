// apps/web/scripts/mobile-workspace-shots.mjs
//
// Phone screenshots of the Workspace (/projects) and a project page, as the test account,
// against a running web server and the database it points at. Free: no model calls; any
// background work the fixture queues is dropped.
//
//   node apps/web/scripts/mobile-workspace-shots.mjs --base http://localhost:5190 \
//     --out /abs/dir [--keep] [--wide] [--only workspace,folder,list,select,project,child]
//
// Seeds a folder project with three projects inside it, two loose projects (one with a very
// long title), a few tasks and a document, then saves iPhone 14 screenshots of each screen and
// prints any element wider than the screen. Cleans up unless --keep.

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
const out = arg('--out', '/tmp/mobile-workspace');
const keep = args.includes('--keep');
// --wide: the same walk at laptop size, to check a phone fix didn't move the wide layout.
const wide = args.includes('--wide');
const only = arg('--only', 'workspace,folder,list,select,project,child').split(',');
mkdirSync(out, { recursive: true });
const admin = createAdmin(env);
const PREFIX = 'MWS · ';

const startedAt = new Date().toISOString();
const owner = await signInTestAccount({ which: 'main', base, env, admin });

async function cleanup() {
	await admin
		.from('onto_documents')
		.delete()
		.like('title', 'MWS · %')
		.eq('created_by', owner.actorId);
	await admin
		.from('onto_tasks')
		.delete()
		.like('title', 'MWS · %')
		.eq('created_by', owner.actorId);
	await admin
		.from('onto_projects')
		.delete()
		.like('name', `${PREFIX}%`)
		.eq('created_by', owner.actorId);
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

const folder = await project('Marketing', {
	description: 'Everything marketing: launches, content and outreach.'
});
const kids = [];
for (const name of [
	'Spring launch',
	'Weekly newsletter and content calendar',
	'Creator outreach'
]) {
	const id = await project(name);
	const moved = await owner.call('PUT', `/api/onto/projects/${id}/parent`, {
		parent_project_id: folder
	});
	if (moved.status !== 200)
		throw new Error(`move ${name}: ${moved.status} ${JSON.stringify(moved.error)}`);
	kids.push(id);
}
const long = await project(
	'Rebuild the onboarding flow so new people reach their first useful brief in under five minutes'
);
const plain = await project('Garage cleanout');

const day = (d) => new Date(Date.now() + d * 86400000).toISOString();
const tasks = [
	[long, 'Map every step a new person sees today', day(-2)],
	[long, 'Write the welcome screen copy', day(1)],
	[long, 'Cut the calendar step from day one', day(3)],
	[long, 'Ship the one-screen signup to everyone', day(9)],
	[kids[0], 'Book the launch podcast', day(2)],
	[kids[1], 'Draft this week’s issue', day(0)],
	[plain, 'Haul boxes to the donation center', day(5)]
];
await admin.from('onto_tasks').insert(
	tasks.map(([project_id, title, due_at]) => ({
		project_id,
		title,
		due_at,
		type_key: 'task.default',
		state_key: 'todo',
		created_by: owner.actorId
	}))
);
await admin.from('onto_documents').insert({
	project_id: long,
	title: 'Onboarding notes',
	type_key: 'document.default',
	state_key: 'draft',
	content: 'What people get stuck on, in their words.',
	created_by: owner.actorId
});
// Loose items so the Workspace list (and its Workspace / Projects switch on phones) shows.
const looseIds = [];
for (const [kind, text] of [
	['note', 'MWS · Idea: a weekly check-in email that shows what moved'],
	['task', 'MWS · Call the printer about the flyers'],
	['note', 'MWS · Notes from the coffee chat with Sam about pricing tiers and annual plans']
]) {
	const saved = await owner.call('POST', '/api/workspace/capture', { kind, text, source: 'web' });
	if (saved.status !== 201)
		console.log(`capture failed: ${saved.status} ${JSON.stringify(saved.error)}`);
	const id = saved.data?.item?.id ?? saved.data?.id;
	if (id) looseIds.push([kind, id]);
	else console.log(`capture returned ${JSON.stringify(saved.data).slice(0, 200)}`);
}
await dropQueuedJobs(admin, owner.userId, startedAt);

const { chromium, devices } = await import('@playwright/test');
const browser = await chromium.launch({ args: ['--js-flags=--max-old-space-size=4096'] });

async function freshPage() {
	const context = await browser.newContext(
		wide ? { viewport: { width: 1280, height: 900 } } : { ...devices['iPhone 14'] }
	);
	await context.addCookies(
		owner.cookie.split('; ').map((pair) => {
			const i = pair.indexOf('=');
			return { name: pair.slice(0, i), value: pair.slice(i + 1), url: base };
		})
	);
	const page = await context.newPage();
	page.on('pageerror', (error) => console.log(`page error: ${error.message}`));
	// Answer the privacy banner once it shows, so it never covers the bottom of a screenshot.
	page.on('load', () => {
		page.getByRole('button', { name: 'Necessary only' })
			.click({ timeout: 20000 })
			.catch(() => {});
	});
	return page;
}

async function overflow(page, label) {
	const wide = await page.evaluate(() => {
		const w = document.documentElement.clientWidth;
		const hits = [];
		for (const el of document.querySelectorAll('body *')) {
			const r = el.getBoundingClientRect();
			if (r.width === 0 || r.height === 0) continue;
			if (r.right > w + 1 || r.left < -1) {
				const style = getComputedStyle(el);
				if (style.position === 'fixed' && style.visibility === 'hidden') continue;
				hits.push(
					`${el.tagName.toLowerCase()}.${String(el.className).split(' ').slice(0, 3).join('.')} ${Math.round(r.left)}..${Math.round(r.right)}`
				);
			}
		}
		return { w, scroll: document.documentElement.scrollWidth, hits: hits.slice(0, 12) };
	});
	console.log(`[${label}] width ${wide.w}, scrollWidth ${wide.scroll}`);
	for (const hit of wide.hits) console.log(`   wider than screen: ${hit}`);
}

async function shot(page, name, full = false) {
	const path = `${out}/${name}.png`;
	await page.screenshot({ path, fullPage: full });
	console.log(`saved ${path}`);
}

try {
	if (['workspace', 'folder', 'list', 'select'].some((step) => only.includes(step))) {
		const page = await freshPage();
		await page.goto(`${base}/projects`, { waitUntil: 'domcontentloaded', timeout: 90000 });
		await page
			.getByText(`${PREFIX}Garage cleanout`)
			.first()
			.waitFor({ state: 'attached', timeout: 45000 });
		await page.waitForTimeout(2500);
		await overflow(page, 'workspace');
		await shot(page, '01-workspace-top');
		await shot(page, '02-workspace-full', true);
		const projectsSwitch = page
			.getByRole('group', { name: 'Show' })
			.getByRole('button', { name: /Projects/ });
		if (await projectsSwitch.isVisible().catch(() => false)) {
			await projectsSwitch.click();
			await page.waitForTimeout(1200);
			await overflow(page, 'projects switch');
			await shot(page, '02b-projects-switch');
		}

		if (only.includes('folder')) {
			// A project holding others is one folder tile; a tap opens it as a sheet.
			const folderTile = page.getByRole('link', { name: /Opens as a folder/ }).first();
			if (await folderTile.count()) {
				await folderTile.scrollIntoViewIfNeeded();
				await folderTile.click();
				await page.getByRole('dialog').first().waitFor({ timeout: 15000 });
			} else console.log('no folder tile found');
			await page.waitForTimeout(900);
			await overflow(page, 'folder open');
			await shot(page, '03-folder-open');
			await page.keyboard.press('Escape');
			await page.waitForTimeout(600);
		}

		if (only.includes('list')) {
			// List view: Arrange → List, then open the folder's row.
			const arrange = page.getByRole('button', { name: /^Arrange projects/ });
			const visibleArrange = (await arrange.first().isVisible())
				? arrange.first()
				: arrange.last();
			await visibleArrange.click();
			await page.getByRole('menuitemradio', { name: 'List', exact: true }).click();
			await page.waitForTimeout(900);
			await shot(page, '03b-list');
			const toggle = page.locator('[data-family-toggle]').first();
			if (await toggle.count()) {
				await toggle.scrollIntoViewIfNeeded();
				await toggle.click();
			} else console.log('no row toggle found');
			await page.waitForTimeout(900);
			await overflow(page, 'list open');
			await shot(page, '03c-list-open', true);
			// Leave the account on Icons for the next run.
			await visibleArrange.click();
			await page.getByRole('menuitemradio', { name: 'Icons', exact: true }).click();
		}

		if (only.includes('select')) {
			const tile = page.locator('a', { hasText: `${PREFIX}Rebuild the onboarding` }).first();
			await tile.scrollIntoViewIfNeeded();
			await tile.click();
			await page.waitForTimeout(800);
			if ((await page.url()).includes('/projects/'))
				console.log(`select navigated to ${page.url()}`);
			else {
				await tile.click().catch(() => {});
			}
			await page.waitForTimeout(3000);
			console.log(`after select: ${page.url().replace(base, '')}`);
			await overflow(page, 'selected');
			await shot(page, '04-selected');
			await shot(page, '05-selected-full', true);
		}
		await page.context().close();
	}

	if (only.includes('project')) {
		const page = await freshPage();
		await page.goto(`${base}/projects/${long}`, {
			waitUntil: 'domcontentloaded',
			timeout: 90000
		});
		await page.getByText('Rebuild the onboarding').first().waitFor({ timeout: 45000 });
		await page.waitForTimeout(3000);
		await overflow(page, 'project page');
		await shot(page, '06-project-top');
		await shot(page, '07-project-full', true);
		await page.context().close();

		const folderPage = await freshPage();
		await folderPage.goto(`${base}/projects/${folder}`, {
			waitUntil: 'domcontentloaded',
			timeout: 90000
		});
		await folderPage.getByText('Marketing').first().waitFor({ timeout: 45000 });
		await folderPage.waitForTimeout(3000);
		await overflow(folderPage, 'folder project page');
		await shot(folderPage, '08-folder-project-top');
		await shot(folderPage, '09-folder-project-full', true);
		await folderPage.context().close();
	}

	if (only.includes('child')) {
		// A project inside a folder: its full page, then its card on the Workspace page.
		const childPage = await freshPage();
		await childPage.goto(`${base}/projects/${kids[1]}`, {
			waitUntil: 'domcontentloaded',
			timeout: 90000
		});
		await childPage.getByText('Weekly newsletter').first().waitFor({ timeout: 45000 });
		await childPage.waitForTimeout(3000);
		await overflow(childPage, 'child project page');
		await shot(childPage, '10-child-project-top');
		await childPage.context().close();

		const childCard = await freshPage();
		await childCard.goto(`${base}/projects?open=project:${kids[1]}`, {
			waitUntil: 'domcontentloaded',
			timeout: 90000
		});
		await childCard.getByRole('article').first().waitFor({ timeout: 45000 });
		await childCard.waitForTimeout(3000);
		await overflow(childCard, 'child card');
		await shot(childCard, '11-child-card');
		await childCard.context().close();
	}
} finally {
	await browser.close();
	if (!keep) await cleanup();
	else console.log(`kept fixture: folder ${folder}, long ${long}`);
}
