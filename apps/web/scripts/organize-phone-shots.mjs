// apps/web/scripts/organize-phone-shots.mjs
//
// Phone walkthrough of Organize inside a project's card on /projects, as the test account,
// against a running web server and the database it points at. Free: no model calls; any
// background work the fixture queues is dropped.
//
//   node apps/web/scripts/organize-phone-shots.mjs --base http://localhost:5196 \
//     --out /abs/dir [--keep] [--wide]
//
// Seeds two projects (one with a long name, nested docs, a sub-project so "In this family"
// shows), then saves iPhone 14 screenshots of each step: arrival, project picker, both panes,
// the "Move to…" sheet, the pending tray, Review, after Apply, and History. Prints any element
// wider than the screen at each step. Cleans up unless --keep.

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
const base = arg('--base', 'http://localhost:5196');
const out = arg('--out', '/tmp/organize-phone');
const keep = args.includes('--keep');
const wide = args.includes('--wide');
mkdirSync(out, { recursive: true });
const admin = createAdmin(env);
const PREFIX = 'OPS · ';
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
	const { data: batches } = await admin
		.from('onto_organize_batches')
		.select('id, inverse_of')
		.eq('user_id', owner.userId)
		.overlaps('project_ids', ids);
	const inverses = (batches ?? []).filter((b) => b.inverse_of).map((b) => b.id);
	if (inverses.length) await admin.from('onto_organize_batches').delete().in('id', inverses);
	if (batches?.length)
		await admin
			.from('onto_organize_batches')
			.delete()
			.in(
				'id',
				batches.map((b) => b.id)
			);
	for (const table of ['onto_tasks', 'onto_documents'])
		await admin.from(table).delete().in('project_id', ids);
	await admin.from('onto_projects').delete().in('id', ids).not('parent_project_id', 'is', null);
	const { error } = await admin.from('onto_projects').delete().in('id', ids);
	if (error) console.log(`cleanup: ${error.message}; remove ${PREFIX}* by hand`);
}
await cleanup();

async function project(name) {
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
	return data.id;
}
// Docs go in straight through the admin client with a hand-built tree: the documents API
// queues embedding and project-review jobs the prod worker picks up within seconds.
const trees = new Map();
async function doc(project_id, title, parent = null) {
	const { data, error } = await admin
		.from('onto_documents')
		.insert({
			project_id,
			title,
			type_key: 'document.default',
			state_key: 'draft',
			content: 'Fixture.',
			created_by: owner.actorId
		})
		.select('id')
		.single();
	if (error) throw new Error(`doc ${title}: ${error.message}`);
	const node = { id: data.id, title, children: [] };
	const siblings = parent ? parent.children : (trees.get(project_id) ?? []);
	node.order = siblings.length;
	siblings.push(node);
	if (!parent) trees.set(project_id, siblings);
	return node;
}

const arc = await project('Arc workspace');
const other = await project(
	'Marketing site rebuild and the new pricing page for the spring launch'
);
const kid = await project('Arc newsletter');

const research = await doc(arc, 'Research');
await doc(arc, 'Interview notes with the first ten beta users about onboarding', research);
const comp = await doc(arc, 'Competitor teardown', research);
await doc(arc, 'Pricing pages we like', comp);
await doc(arc, 'Launch plan');
await doc(arc, 'Brand voice');
const pages = await doc(other, 'Pages');
await doc(other, 'Homepage copy', pages);
await doc(other, 'Pricing page draft');
for (const [id, root] of trees) {
	const { error } = await admin
		.from('onto_projects')
		.update({ doc_structure: { version: 1, root } })
		.eq('id', id);
	if (error) throw new Error(`tree: ${error.message}`);
}
// Nesting after the tree is written: it adds the shared folder doc to the parent's tree.
await owner.call('PUT', `/api/onto/projects/${kid}/parent`, { parent_project_id: arc });
const by = { created_by: owner.actorId, type_key: 'task.default', state_key: 'todo' };
await admin.from('onto_tasks').insert([
	{ ...by, project_id: arc, title: 'Write the welcome email' },
	{ ...by, project_id: arc, title: 'Pick three testimonials for the pricing page' },
	{ ...by, project_id: arc, title: 'Book the podcast recording' },
	{ ...by, project_id: other, title: 'Ship the new hero section' }
]);
await dropQueuedJobs(admin, owner.userId, startedAt);

const { chromium, devices } = await import('@playwright/test');
const browser = await chromium.launch({ args: ['--js-flags=--max-old-space-size=4096'] });
const context = await browser.newContext(
	wide ? { viewport: { width: 1360, height: 900 } } : { ...devices['iPhone 14'] }
);
await context.addCookies(
	owner.cookie.split('; ').map((pair) => {
		const i = pair.indexOf('=');
		return { name: pair.slice(0, i), value: pair.slice(i + 1), url: base };
	})
);
const page = await context.newPage();
page.on('pageerror', (error) => {
	if (!/WebSocket closed without opened/.test(error.message))
		console.log(`page error: ${error.message}`);
});
page.on('load', () => {
	page.getByRole('button', { name: 'Necessary only' })
		.click({ timeout: 20000 })
		.catch(() => {});
});

async function overflow(label) {
	const result = await page.evaluate(() => {
		const w = document.documentElement.clientWidth;
		const hits = [];
		for (const el of document.querySelectorAll('body *')) {
			const r = el.getBoundingClientRect();
			if (r.width === 0 || r.height === 0) continue;
			if (r.right > w + 1 || r.left < -1) {
				// Skip anything clipped by a scrolling ancestor (it can't widen the page).
				let clipped = false;
				for (let p = el.parentElement; p; p = p.parentElement) {
					const s = getComputedStyle(p);
					if (/(auto|scroll|hidden|clip)/.test(s.overflowX)) {
						const pr = p.getBoundingClientRect();
						if (pr.right <= w + 1 && pr.left >= -1) clipped = true;
						break;
					}
				}
				if (clipped) continue;
				hits.push(
					`${el.tagName.toLowerCase()}.${String(el.className).split(' ').slice(0, 4).join('.')} ${Math.round(r.left)}..${Math.round(r.right)}`
				);
			}
		}
		return { w, scroll: document.documentElement.scrollWidth, hits: hits.slice(0, 12) };
	});
	console.log(`[${label}] width ${result.w}, scrollWidth ${result.scroll}`);
	for (const hit of result.hits) console.log(`   wider than screen: ${hit}`);
}
let n = 0;
async function shot(name, full = false) {
	await page.waitForTimeout(500);
	n += 1;
	const path = `${out}/${wide ? 'wide' : 'phone'}-${String(n).padStart(2, '0')}-${name}.png`;
	await page.screenshot({ path, fullPage: full });
	console.log(`saved ${path}`);
	await overflow(name);
}

const card = page.locator('article.view');
try {
	await page.goto(`${base}/projects?open=project:${arc}&tool=organize`, {
		waitUntil: 'domcontentloaded',
		timeout: 90000
	});
	const heading = card.getByRole('heading', { name: 'Organize', level: 1 });
	await heading.waitFor({ timeout: 90000 });
	await card.getByText('Research').first().waitFor({ timeout: 60000 });
	await page.waitForTimeout(1500);
	await shot('arrival');
	await shot('arrival-full', true);

	await card.getByRole('button', { name: 'Choose another project…' }).first().click();
	await card.locator('#organize-project-search').fill('OPS · Marketing');
	await card.getByRole('button', { name: /Marketing site rebuild/ }).waitFor({ timeout: 30000 });
	await shot('picker');
	await card.getByRole('button', { name: /Marketing site rebuild/ }).click();
	await card.getByRole('heading', { name: /Marketing site rebuild/ }).waitFor({ timeout: 30000 });
	await shot('second-project');
	await shot('second-project-full', true);

	// Back to the first pane and move a doc with the arrow button.
	const panes = card.getByLabel('Project panes');
	if (await panes.isVisible()) await panes.getByRole('button').first().click();
	await card.getByRole('button', { name: 'Move Launch plan to…' }).click();
	await page.getByRole('dialog').waitFor({ timeout: 10000 });
	await shot('move-sheet');
	const dialog = page.getByRole('dialog');
	await dialog.locator('select').first().selectOption({ label: `${PREFIX}Marketing site rebuild and the new pricing page for the spring launch` });
	await dialog.locator('select').nth(1).selectOption({ label: 'Pages' });
	await shot('move-sheet-filled');
	await dialog.getByRole('button', { name: 'Add to plan' }).click();
	await page.getByRole('dialog').waitFor({ state: 'detached', timeout: 10000 });
	await shot('one-planned');

	if (await panes.isVisible()) await panes.getByRole('button').first().click();
	await card.getByRole('button', { name: 'Move Write the welcome email to…' }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Add to plan' }).click();
	await page.getByRole('dialog').waitFor({ state: 'detached', timeout: 10000 });
	await shot('two-planned');
	await shot('two-planned-full', true);

	await card.getByRole('button', { name: 'Review changes' }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Apply changes' }).waitFor({ timeout: 30000 });
	await shot('review');
	await page.getByRole('dialog').getByRole('button', { name: 'Apply changes' }).click();
	await page.getByRole('dialog').waitFor({ state: 'detached', timeout: 30000 });
	await page.waitForTimeout(2500);
	await shot('after-apply');
	await shot('after-apply-full', true);

	await card.getByRole('button', { name: 'History' }).click();
	await page.getByRole('dialog').getByText('Undo batch').first().waitFor({ timeout: 30000 });
	await shot('history');
} catch (error) {
	console.log(`STOPPED: ${error.message}`);
	await page.screenshot({ path: `${out}/${wide ? 'wide' : 'phone'}-stopped.png` });
} finally {
	await browser.close();
	if (!keep) await cleanup();
	else console.log('kept fixture (--keep)');
}
