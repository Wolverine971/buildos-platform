// apps/web/scripts/chat-start-screen-e2e.mjs
//
// Browser walk-through of the chat's start screen against a running web server. Free: no model
// calls, no chat message sent, nothing written. Signs in as the test account (left empty, per
// docs/testing/TEST_ACCOUNTS.md) and feeds the browser a sample project list, so the tiles show
// without creating projects.
//
//   node apps/web/scripts/chat-start-screen-e2e.mjs [--base http://localhost:5173]
//     [--screenshot /abs/path/prefix]
//
// Checks: one screen holds Everything, A person, New project and the project tiles (same tiles
// as the Workspace); a folder opens to its projects; a tile goes straight to that project's
// "what in it" screen, which shows the project's tile; desktop and phone.

import { createAdmin, readWebEnv, signInTestAccount } from './lib/test-accounts.mjs';

const env = readWebEnv();
const args = process.argv.slice(2);
const base = args.includes('--base') ? args[args.indexOf('--base') + 1] : 'http://localhost:5173';
const shotPrefix = args.includes('--screenshot')
	? args[args.indexOf('--screenshot') + 1]
	: '/tmp/chat-start';
const admin = createAdmin(env);

let failures = 0;
function check(label, ok, detail) {
	console.log(
		`${ok ? '✓' : '✗'} ${label}${ok || detail === undefined ? '' : ` (${String(detail).slice(0, 300)})`}`
	);
	if (!ok) failures++;
}

const day = 86_400_000;
const ago = (days) => new Date(Date.now() - days * day).toISOString();
const signals = (touchedDaysAgo, doneRecent, mix = {}) => ({
	last_touch_at: ago(touchedDaysAgo),
	done_recent: doneRecent,
	overdue: 0,
	in_progress: 0,
	scheduled: 0,
	backlog: 0,
	...mix
});
const sample = (id, name, emoji, updatedDaysAgo, sig, extra = {}) => ({
	id,
	kind: 'project',
	name,
	description: null,
	type_key: 'project.base',
	state_key: 'active',
	task_count: 0,
	document_count: 3,
	updated_at: ago(updatedDaysAgo),
	created_at: ago(90),
	emoji,
	parent_project_id: null,
	has_collaborators: false,
	signals: sig,
	...extra
});
const PROJECTS = [
	sample('zz-ws', 'Workspace', null, 0, null, { kind: 'workspace' }),
	sample('zz-cadre', 'The Cadre', ['🎯', '🪖'], 0, signals(0, 4, { overdue: 2, backlog: 9 })),
	sample(
		'zz-cadre-content',
		'The Cadre Content Ops',
		['🎬', '🎓'],
		0,
		signals(0, 1, { backlog: 6 }),
		{
			parent_project_id: 'zz-cadre'
		}
	),
	sample('zz-radar', 'Radar', ['📡', '📰'], 0, signals(1, 0)),
	sample(
		'zz-wayne',
		'Wayne Strategies',
		['🏢', '🧭'],
		1,
		signals(1, 2, { overdue: 5, backlog: 20 })
	),
	...['Client A', 'Client B', 'Client C', 'Client D'].map((name, i) =>
		sample(`zz-wayne-${i}`, name, ['🎯'], 3 + i, signals(3 + i, 0, { backlog: 3 }), {
			parent_project_id: 'zz-wayne'
		})
	),
	sample('zz-studio', 'DJ Wayne Studio', ['🧰', '📍'], 2, signals(2, 0, { in_progress: 2 })),
	sample('zz-family', 'Family Weekly Tasks', ['🏠', '🎒'], 8, signals(20, 0, { scheduled: 4 })),
	sample('zz-9takes', '9takes', ['🧠', '💬'], 9, signals(9, 1, { backlog: 2 })),
	sample('zz-book', '100-Day Nonfiction Book Sprint', ['📖', '📈'], 40, signals(70, 0)),
	sample('zz-church', 'Church Ladies', ['⛪', '📖'], 30, signals(30, 0, { backlog: 1 })),
	sample('zz-done', 'Finished Thing', ['✅'], 5, signals(5, 0), { state_key: 'completed' })
];
const ENTITIES = [
	{
		id: 'zz-t1',
		name: 'Speed Hunt: site pieces from the campaign plan',
		type: 'task',
		metadata: { state_key: 'todo', priority: 2, due_at: ago(-4) }
	},
	{
		id: 'zz-t2',
		name: 'Decide: can past students post photos to the feed?',
		type: 'task',
		metadata: { state_key: 'todo', priority: 2, due_at: ago(-11) }
	},
	{
		id: 'zz-t3',
		name: 'Deploy the app work that is built but not live',
		type: 'task',
		metadata: { state_key: 'in_progress', priority: 3 }
	}
];

const owner = await signInTestAccount({ which: 'main', base, env, admin });
const { chromium } = await import('@playwright/test');
const browser = await chromium.launch({ args: ['--js-flags=--max-old-space-size=4096'] });

async function openContext(options) {
	const context = await browser.newContext(options);
	await context.addCookies(
		owner.cookie.split('; ').map((pair) => {
			const i = pair.indexOf('=');
			return { name: pair.slice(0, i), value: pair.slice(i + 1), url: base };
		})
	);
	// The sample list, and nothing project-scoped reaches the server for the sample ids.
	// Playwright tries the last-registered route first, so the catch-all goes first.
	await context.route(/\/api\/(agent|onto\/projects\/zz-)/, (route) =>
		route.fulfill({ json: { success: true, data: {} } })
	);
	await context.route('**/api/projects/summaries', (route) =>
		route.fulfill({ json: { success: true, data: { projects: PROJECTS } } })
	);
	await context.route('**/api/onto/projects/zz-*/entities**', (route) =>
		route.fulfill({ json: { success: true, data: ENTITIES } })
	);
	return context;
}

async function walk(label, options) {
	const context = await openContext(options);
	const page = await context.newPage();
	const errors = [];
	page.on('pageerror', (error) => errors.push(error.message));
	const shot = async (name) => {
		const path = `${shotPrefix}-${label}-${name}.png`;
		await page.screenshot({ path });
		console.log(`saved ${path}`);
	};

	await page.goto(`${base}/projects`, { waitUntil: 'domcontentloaded', timeout: 90000 });
	const open = page.getByRole('button', { name: /workspace chat/i }).first();
	await open.waitFor({ timeout: 60000 });
	const dialog = page.getByRole('dialog').last();
	const heading = dialog.getByText('What do you want to talk about?');
	// The first click can land before the page hydrates; try again until the chat opens.
	for (let attempt = 0; attempt < 8 && !(await heading.isVisible()); attempt++) {
		await open.click().catch(() => {});
		await heading.waitFor({ timeout: 6000 }).catch(() => {});
	}
	if (!(await heading.isVisible())) {
		await shot('failed-open');
		throw new Error('the chat did not open on its start screen');
	}
	await page.waitForTimeout(1400); // tiles unfold one by one
	await shot('start');

	check(
		`${label}: Everything card`,
		await dialog.getByRole('button', { name: /^everything/i }).isVisible()
	);
	check(
		`${label}: person card`,
		await dialog.getByRole('button', { name: /a person or company/i }).isVisible()
	);
	check(
		`${label}: new project card`,
		await dialog.getByRole('button', { name: /^new project/i }).isVisible()
	);
	check(
		`${label}: Radar tile`,
		await dialog.getByRole('button', { name: 'Chat about Radar' }).isVisible()
	);
	check(
		`${label}: finished and Workspace not tiles`,
		(await dialog
			.getByRole('button', { name: /chat about (finished thing|workspace)/i })
			.count()) === 0
	);
	const tileEmoji = await dialog.getByRole('button', { name: 'Chat about Radar' }).innerText();
	check(`${label}: tile shows the project's emoji`, tileEmoji.includes('📡'), tileEmoji);

	// A folder opens to its projects.
	await dialog.getByRole('button', { name: /wayne strategies: folder/i }).click();
	await dialog.getByRole('button', { name: 'Chat about Client C' }).waitFor({ timeout: 10000 });
	await page.waitForTimeout(800);
	await shot('folder');
	check(
		`${label}: folder shows its main project`,
		await dialog.getByRole('button', { name: 'Chat about Wayne Strategies' }).isVisible()
	);
	await dialog.getByRole('button', { name: /back/i }).first().click();
	await dialog.getByText('What do you want to talk about?').waitFor({ timeout: 10000 });

	// A tile goes straight to "what in it".
	await dialog.getByRole('button', { name: 'Chat about Radar' }).click();
	await dialog.getByRole('button', { name: /the whole project/i }).waitFor({ timeout: 20000 });
	await dialog.getByText('Speed Hunt').first().waitFor({ timeout: 10000 });
	await page.waitForTimeout(400);
	await shot('project');
	check(
		`${label}: project screen names the project`,
		await dialog.getByRole('heading', { name: 'Radar' }).last().isVisible()
	);

	check(`${label}: no page errors`, errors.length === 0, errors.join(' | '));
	await context.close();
}

try {
	await walk('desktop', { viewport: { width: 1280, height: 900 } });
	await walk('phone', {
		viewport: { width: 390, height: 844 },
		isMobile: true,
		hasTouch: true,
		deviceScaleFactor: 2
	});
} finally {
	await browser.close();
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
