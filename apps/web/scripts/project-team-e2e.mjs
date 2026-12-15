// apps/web/scripts/project-team-e2e.mjs
//
// Two-account walk-through of the project overview's Team section against a running web
// server and the database it points at. Free: no model calls; background work the task
// insert queues is dropped before a worker picks it up.
//
//   node apps/web/scripts/project-team-e2e.mjs [--base http://localhost:5173] [--keep]
//     [--screenshot /abs/path/prefix]
//
// The owner is the test account, the teammate is the second test account
// (docs/testing/TEST_ACCOUNTS.md). The teammate opens the project, time passes, the owner
// adds a task and posts an update to the team. Then the teammate sees: both members, the
// owner's task line marked new, "since you last looked" counting it, the update unread, an
// in-app notification for it, and no owner's idle agents. The owner sees when the teammate
// last opened the project. With --screenshot, both views are captured in headless Chromium.
// Cleans up unless --keep.

import {
	createAdmin,
	dropQueuedJobs,
	readWebEnv,
	signInTestAccount
} from './lib/test-accounts.mjs';

const env = readWebEnv();
const args = process.argv.slice(2);
const base = args.includes('--base') ? args[args.indexOf('--base') + 1] : 'http://localhost:5173';
const keep = args.includes('--keep');
const shotPrefix = args.includes('--screenshot') ? args[args.indexOf('--screenshot') + 1] : null;
const admin = createAdmin(env);

let failures = 0;
function check(label, ok, detail) {
	console.log(
		`${ok ? '✓' : '✗'} ${label}${ok || detail === undefined ? '' : ` (${JSON.stringify(detail).slice(0, 400)})`}`
	);
	if (!ok) failures++;
}

const startedAt = new Date().toISOString();
const owner = await signInTestAccount({ which: 'main', base, env, admin });
const mate = await signInTestAccount({ which: 'second', base, env, admin });
console.log('accounts ready');

// Sweep fixtures an earlier crashed run left behind.
await admin
	.from('onto_projects')
	.delete()
	.like('name', 'PTEAM · %')
	.eq('created_by', owner.actorId);

const stamp = new Date().toISOString().slice(0, 16);
const { data: project, error: projectError } = await admin
	.from('onto_projects')
	.insert({
		name: `PTEAM · Launch plan ${stamp}`,
		type_key: 'project.base',
		created_by: owner.actorId
	})
	.select('id')
	.single();
if (projectError) throw new Error(`project: ${projectError.message}`);
await admin.from('onto_project_members').upsert(
	[
		{ project_id: project.id, actor_id: owner.actorId, role_key: 'owner', access: 'admin' },
		{ project_id: project.id, actor_id: mate.actorId, role_key: 'editor', access: 'write' }
	],
	{ onConflict: 'project_id,actor_id' }
);

const team = async (who) => {
	const response = await who.call('GET', `/api/onto/projects/${project.id}/team`);
	return response?.data?.team ?? { error: response?.error, status: response?.status };
};

try {
	// 1. The teammate opens the project, then that visit is pushed two hours back.
	const first = await team(mate);
	check('teammate loads the team', Boolean(first?.members), first);
	check('first visit has no "since" yet', first?.since === null, first?.since);
	await admin
		.from('onto_project_member_visits')
		.update({ last_opened_at: new Date(Date.now() - 2 * 3600_000).toISOString() })
		.eq('project_id', project.id)
		.eq('actor_id', mate.actorId);

	// 2. The owner adds a task and posts an update.
	const created = await owner.call('POST', '/api/onto/tasks/create', {
		project_id: project.id,
		title: 'Book the venue for the launch'
	});
	check('owner adds a task', created?.status < 300, created);
	const posted = await owner.call('POST', '/api/onto/comments', {
		project_id: project.id,
		entity_type: 'project',
		entity_id: project.id,
		body: 'Venue is booked for Friday. Can you send the invite list?'
	});
	check('owner posts an update to the team', posted?.status < 300, posted);
	const mentioned = await owner.call('POST', '/api/onto/comments', {
		project_id: project.id,
		entity_type: 'project',
		entity_id: project.id,
		body: `[[user:${mate.userId}|${mate.name}]] the caterer needs a headcount.`
	});
	check('owner posts an update that @mentions the teammate', mentioned?.status < 300, mentioned);
	await dropQueuedJobs(admin, owner.userId, startedAt);

	// 3. The teammate comes back.
	const back = await team(mate);
	check('two members', back?.members?.length === 2, back?.members);
	const ownerRow = back?.members?.find((m) => !m.isMe);
	check('owner’s idle agents stay private', ownerRow?.idleAgentCount === 0, ownerRow);
	const taskLine = back?.activity?.find((a) => a.entityType === 'task');
	check('owner’s task shows in the feed as new', taskLine?.isNew === true, back?.activity);
	check(
		'since you last looked counts the task and the update',
		back?.since?.byType?.task === 1 && back?.since?.newComments === 2,
		back?.since
	);
	const update = back?.comments?.find((c) => /Venue/.test(c.body ?? ''));
	const mentionUpdate = back?.comments?.find((c) => /caterer/.test(c.body ?? ''));
	check(
		'a mention reads as @name, not markup',
		mentionUpdate?.body === `@${mate.name} the caterer needs a headcount.`,
		mentionUpdate
	);
	check(
		'update shows unread with its text',
		update?.unread === true && /Venue/.test(update?.body ?? ''),
		back?.comments
	);

	const { data: notes } = await admin
		.from('user_notifications')
		.select('id, title, event_type')
		.eq('user_id', mate.userId)
		.eq('event_type', 'project.update.posted')
		.gte('created_at', startedAt);
	check(
		'teammate got one update notification (the mention got its own)',
		(notes ?? []).length === 1,
		notes
	);
	const { data: mentionNotes } = await admin
		.from('user_notifications')
		.select('id')
		.eq('user_id', mate.userId)
		.eq('event_type', 'comment.mentioned')
		.gte('created_at', startedAt);
	check('teammate got the mention notification', (mentionNotes ?? []).length === 1, mentionNotes);
	const { data: ownerNotes } = await admin
		.from('user_notifications')
		.select('id')
		.eq('user_id', owner.userId)
		.eq('event_type', 'project.update.posted')
		.gte('created_at', startedAt);
	check(
		'author is not notified of their own update',
		(ownerNotes ?? []).length === 0,
		ownerNotes
	);

	// The teammate does something of their own, for the owner's filtered view.
	const mateTask = await mate.call('POST', '/api/onto/tasks/create', {
		project_id: project.id,
		title: 'Send the invite list to the caterer'
	});
	check('teammate adds a task', mateTask?.status < 300, mateTask);
	await dropQueuedJobs(admin, mate.userId, startedAt);

	// 4. The owner sees when the teammate last opened it, and the teammate's own lines.
	const ownerTeam = await team(owner);
	const mateLines = ownerTeam?.activity?.filter((a) => a.actorId === mate.actorId) ?? [];
	check(
		'the teammate\u2019s own work is there to filter to',
		mateLines.some((a) => a.titles?.includes('Send the invite list to the caterer')),
		ownerTeam?.activity
	);
	const ownerView = await team(owner);
	const mateRow = ownerView?.members?.find((m) => !m.isMe);
	check('owner sees the teammate’s last open', Boolean(mateRow?.lastOpenedAt), mateRow);

	if (shotPrefix) {
		const { chromium } = await import('@playwright/test');
		const browser = await chromium.launch();
		for (const [who, label] of [
			[mate, 'teammate'],
			[owner, 'owner']
		]) {
			for (const [width, name] of [
				[1280, 'wide'],
				[390, 'phone']
			]) {
				const context = await browser.newContext({ viewport: { width, height: 1100 } });
				// The project opens on the home screen, which would start today's brief for an
				// account that has none (a real model call). Free means free.
				await context.route('**/api/daily-briefs/ensure-today', (route) => route.abort());
				await context.addCookies(
					who.cookie.split('; ').map((pair) => {
						const at = pair.indexOf('=');
						return { name: pair.slice(0, at), value: pair.slice(at + 1), url: base };
					})
				);
				const page = await context.newPage();
				await page.goto(`${base}/projects/${project.id}?view=overview`, {
					waitUntil: 'domcontentloaded',
					timeout: 60000
				});
				// The test account's first-visit welcome window covers the page: wave it off.
				// It can arrive well after the page has drawn on a busy laptop, so give it time.
				await page
					.getByRole('button', { name: "I'll do this later" })
					.click({ timeout: 20000 })
					.catch(() => undefined);
				const section = page.locator('section[aria-labelledby="team-title"]');
				if (name === 'phone') {
					// Phones fold the section into one row: closed, opened, one person opened.
					const toggle = page.getByRole('button', { name: /^Team · / });
					await toggle.waitFor({ timeout: 20000 });
					await page.waitForTimeout(1500);
					await page.screenshot({ path: `${shotPrefix}-${label}-phone-top.png` });
					if (label === 'owner') {
						// The tab row's magnifier, opened. (Today lives in Home's sidebar now.)
						const search = page.getByRole('button', { name: /^Search goals/ });
						await search.click();
						await page.waitForTimeout(400);
						check(
							'phone: magnifier opens the search box, focused',
							await page
								.getByRole('combobox')
								.evaluate((el) => el === document.activeElement)
						);
						await page.screenshot({ path: `${shotPrefix}-owner-phone-search.png` });
						await page.getByRole('button', { name: 'Close search' }).click();
					}
					await section.screenshot({ path: `${shotPrefix}-${label}-phone.png` });
					check(
						`${label}: phone row starts closed`,
						(await toggle.getAttribute('aria-expanded')) === 'false'
					);
					await toggle.click();
					await page.waitForTimeout(500);
					await section.screenshot({ path: `${shotPrefix}-${label}-phone-open.png` });
					const other = label === 'owner' ? mate.name : owner.name;
					await section
						.getByRole('button', { name: new RegExp(other) })
						.first()
						.click();
					await section.getByRole('button', { name: /Recent activity/ }).click();
					await page.waitForTimeout(600);
					await section.screenshot({
						path: `${shotPrefix}-${label}-phone-person.png`
					});
					console.log(`saved ${shotPrefix}-${label}-phone*.png`);
					await context.close();
					continue;
				}
				// Wider screens also start as one row (faces, head count): closed, then opened.
				const wideToggle = page.getByRole('button', { name: /^Team · / });
				await wideToggle.waitFor({ timeout: 20000 }).catch(async (error) => {
					await page.screenshot({
						path: `${shotPrefix}-${label}-${name}-FAILED.png`
					});
					console.log('at', page.url());
					throw error;
				});
				await page.waitForTimeout(1500);
				await section.screenshot({ path: `${shotPrefix}-${label}-${name}-closed.png` });
				check(
					`${label}: ${name} row starts closed`,
					(await wideToggle.getAttribute('aria-expanded')) === 'false'
				);
				await wideToggle.click();
				await page.waitForTimeout(500);
				await section.screenshot({ path: `${shotPrefix}-${label}-${name}.png` });
				if (label === 'owner') {
					// Click the teammate: the feed narrows to what they did.
					await page
						.getByRole('button', { name: new RegExp(`Show activity for ${mate.name}`) })
						.click();
					await page.waitForTimeout(600);
					await section.screenshot({ path: `${shotPrefix}-owner-${name}-filtered.png` });
					console.log(`saved ${shotPrefix}-owner-${name}-filtered.png`);
					await page.getByRole('button', { name: 'Everyone' }).click();
				}
				if (label === 'owner' && name === 'wide') {
					// The whole Overview: Team above Progress, counts on the Progress title line.
					await page
						.locator('#workspace-overview')
						.screenshot({ path: `${shotPrefix}-owner-overview.png` });
					console.log(`saved ${shotPrefix}-owner-overview.png`);
				}
				if (name === 'wide') {
					// The header has no bare activity icon: while nothing is running, the
					// "right now" list (and the hide-me switch) opens from the ⋯ menu.
					check(
						`${label}: no unlabeled activity button in the header`,
						(await page
							.getByRole('button', { name: 'Live activity in this project' })
							.count()) === 0
					);
					await page.getByRole('button', { name: 'Project options' }).click();
					const here = page.getByRole('menuitem', { name: "Who's here now" });
					if (await here.isVisible().catch(() => false)) {
						await here.click();
						await page.waitForTimeout(600);
						const rightNow = page.getByRole('dialog', {
							name: 'Happening in this project right now'
						});
						check(
							`${label}: ⋯ menu opens "Who's here now"`,
							await rightNow.isVisible()
						);
						await page.screenshot({ path: `${shotPrefix}-${label}-whos-here.png` });
						await page.keyboard.press('Escape');
					} else {
						// Something is running or someone is here: the pill itself is showing.
						await page.keyboard.press('Escape');
						check(
							`${label}: the header pill says what is happening`,
							await page
								.locator('.project-actions button[aria-haspopup="dialog"]')
								.isVisible()
						);
					}
				}
				console.log(`saved ${shotPrefix}-${label}-${name}.png`);
				await context.close();
			}
		}
		await browser.close();
	}
} finally {
	if (!keep) {
		await admin
			.from('user_notifications')
			.delete()
			.eq('user_id', mate.userId)
			.gte('created_at', startedAt);
		await admin.from('onto_projects').delete().eq('id', project.id);
		await dropQueuedJobs(admin, owner.userId, startedAt);
		console.log('cleaned up');
	}
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
