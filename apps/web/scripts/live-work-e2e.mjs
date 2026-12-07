// apps/web/scripts/live-work-e2e.mjs
//
// Two-account walk-through of "what is happening on this project right now" (the live
// marks on the Projects page and the pill in a project's header) against a running web
// server and the database it points at. Free: no model calls. The agent runs it inserts
// are parked or seconds old, so no worker picks them up, and they are deleted at the end.
//
//   node apps/web/scripts/live-work-e2e.mjs [--base http://localhost:5173] [--keep]
//     [--screenshot /abs/path/prefix]
//
// The owner is the test account, the teammate is the second test account
// (docs/testing/TEST_ACCOUNTS.md). The agents in the story belong to the teammate, because
// the test account can be at its limit of three active runs. It checks: a teammate who has the project open shows
// as here (with the item they are looking at) and never to themselves; your own agent
// shows in full and a teammate's as one line with no label (a teammate's outside
// agent opens what it read and changed, never what it said; live-work-drill-e2e.mjs); "needs
// you" counts only for the person being waited on; a connected agent's edit shows under
// its owner's name; "hide me" removes you at once; non-members get nothing. With
// --screenshot, the Projects page, its hover card and the project pill are captured in
// headless Chromium for both people. Cleans up unless --keep.

import { homedir } from 'node:os';
import { existsSync } from 'node:fs';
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
		`${ok ? '✓' : '✗'} ${label}${ok || detail === undefined ? '' : ` (${JSON.stringify(detail).slice(0, 500)})`}`
	);
	if (!ok) failures++;
}

const startedAt = new Date().toISOString();
const owner = await signInTestAccount({ which: 'main', base, env, admin });
const mate = await signInTestAccount({ which: 'second', base, env, admin });
console.log('accounts ready');

const PREFIX = 'PLIVE · ';
async function sweep() {
	await admin
		.from('agent_runs')
		.delete()
		.in('user_id', [owner.userId, mate.userId])
		.like('label', `${PREFIX}%`);
	await admin.from('external_agent_callers').delete().like('caller_key', 'plive:%');
	await admin.from('queue_jobs').delete().like('queue_job_id', 'plive-%');
	await admin
		.from('onto_projects')
		.delete()
		.like('name', `${PREFIX}%`)
		.eq('created_by', owner.actorId);
}
await sweep();

const stamp = new Date().toISOString().slice(0, 16);
async function makeProject(name, withMate) {
	const { data, error } = await admin
		.from('onto_projects')
		.insert({
			name: `${PREFIX}${name} ${stamp}`,
			type_key: 'project.base',
			created_by: owner.actorId
		})
		.select('id, name')
		.single();
	if (error) throw new Error(`project: ${error.message}`);
	await admin.from('onto_project_members').upsert(
		[
			{
				project_id: data.id,
				actor_id: owner.actorId,
				role_key: 'owner',
				access: 'admin'
			},
			...(withMate
				? [
						{
							project_id: data.id,
							actor_id: mate.actorId,
							role_key: 'editor',
							access: 'write'
						}
					]
				: [])
		],
		{ onConflict: 'project_id,actor_id' }
	);
	return data;
}
const project = await makeProject('Launch plan', true);
const solo = await makeProject('Private notes', false);

const live = async (who, query = `?project=${project.id}&recent=1`) => {
	const response = await who.call('GET', `/api/live-work${query}`);
	return response?.data?.live ?? { error: response?.error, status: response?.status };
};
const here = (who, body = {}, id = project.id) =>
	who.call('POST', `/api/onto/projects/${id}/presence`, body);
const mateFirst = mate.name.trim().split(/\s+/)[0];
const ownerFirst = owner.name.trim().split(/\s+/)[0];

try {
	// 1. A quiet project shows nothing, and only the shared one is marked shared.
	const quiet = await live(owner);
	check('quiet project has no cards', !quiet?.projects?.[project.id], quiet);
	const everything = await live(owner, '');
	check(
		'shared list has the shared project and not the private one',
		everything?.shared?.includes(project.id) && !everything?.shared?.includes(solo.id),
		everything?.shared
	);

	// 2. The teammate opens the project.
	check('teammate checks in', (await here(mate))?.status < 300);
	let seen = (await live(owner))?.projects?.[project.id];
	check(
		'owner sees the teammate here',
		seen?.people?.length === 1 && seen.people[0].actorId === mate.actorId,
		seen
	);
	check('a person is not counted as an agent', seen?.working === 0 && seen?.needsYou === 0, seen);
	const self = (await live(mate))?.projects?.[project.id];
	check('nobody sees themselves as "here"', !self, self);
	const allProjects = await live(owner, '');
	check(
		'the all-projects read carries the same person',
		allProjects?.projects?.[project.id]?.people?.length === 1,
		allProjects?.projects
	);
	const team = await owner.call('GET', `/api/onto/projects/${project.id}/team`);
	check(
		'Team section marks the teammate "Here now"',
		team?.data?.team?.members?.find((m) => m.actorId === mate.actorId)?.hereNow === true,
		team?.data?.team?.members
	);

	// 3. The teammate opens a task; the owner sees which one.
	const created = await owner.call('POST', '/api/onto/tasks/create', {
		project_id: project.id,
		title: 'Book the venue for the launch'
	});
	const taskId = created?.data?.task?.id ?? created?.data?.id;
	check('owner adds a task', created?.status < 300 && Boolean(taskId), created);
	await dropQueuedJobs(admin, owner.userId, startedAt);
	await here(mate, { viewing: { type: 'task', id: taskId } });
	seen = (await live(owner))?.projects?.[project.id];
	check(
		'owner sees what the teammate is looking at',
		seen?.cards?.[0]?.doing === 'Looking at task “Book the venue for the launch”',
		seen?.cards?.[0]
	);

	// 4. People who are not on a project get nothing from it.
	const outsider = await live(mate, `?project=${solo.id}`);
	check(
		'a non-member reads nothing about a project',
		outsider?.projects &&
			Object.keys(outsider.projects).length === 0 &&
			outsider.shared?.length === 0,
		outsider
	);
	const refused = await here(mate, {}, solo.id);
	check(
		'a non-member cannot check in',
		refused?.status === 403 || refused?.status === 404,
		refused
	);

	// 5. The teammate's agents: one working, one waiting for the teammate's review.
	const runRow = (label, status) => ({
		user_id: mate.userId,
		trigger: 'manual',
		label: `${PREFIX}${label}`,
		goal: `${PREFIX}${label}. Secret detail teammates must never see.`,
		context_type: 'project',
		project_id: project.id,
		status,
		started_at: new Date().toISOString()
	});
	const { data: runs, error: runError } = await admin
		.from('agent_runs')
		.insert([
			runRow('Draft the December update', 'running'),
			runRow('Tidy the launch docs', 'proposal_ready')
		])
		.select('id, status');
	check('fixture agent runs inserted', !runError && runs?.length === 2, runError);

	await here(owner);
	const mine = (await live(mate))?.projects?.[project.id];
	check('yours: 1 working, 1 needs you', mine?.working === 1 && mine?.needsYou === 1, mine);
	check(
		'yours: what needs you is first and can be opened',
		mine?.cards?.[0]?.state === 'needs_you' && mine.cards[0].open?.kind === 'agent_run',
		mine?.cards?.[0]
	);
	check(
		'you see your own labels',
		mine?.cards?.some((card) => card.who === `${PREFIX}Draft the December update`),
		mine?.cards?.map((card) => card.who)
	);

	const theirs = (await live(owner))?.projects?.[project.id];
	const theirText = JSON.stringify(theirs ?? {});
	check(
		'teammate: 2 agents, none needing them',
		theirs?.working === 2 && theirs?.needsYou === 0,
		theirs
	);
	check(
		'teammate sees whose agent it is and nothing to open',
		theirs?.cards
			?.filter((card) => card.kind === 'agent_run')
			.every((card) => card.who === `${mateFirst}’s agent` && card.open === null) &&
			theirs.cards.filter((card) => card.kind === 'agent_run').length === 2,
		theirs?.cards
	);
	check(
		'teammate never receives the label or the prompt',
		!theirText.includes('December') &&
			!theirText.includes('Secret') &&
			!theirText.includes('Tidy'),
		theirText
	);
	check(
		'teammate is told who the review waits on',
		theirs?.cards?.some((card) => card.doing === `Waiting on ${mateFirst} to review`),
		theirs?.cards?.map((card) => card.doing)
	);

	// 6. The owner's connected agent edits the task; the teammate sees it under the owner's name.
	const { data: caller, error: callerError } = await admin
		.from('external_agent_callers')
		.insert({
			user_id: owner.userId,
			provider: 'claude-code',
			caller_key: `plive:${Date.now()}`,
			token_hash: `plive-${Date.now()}`,
			token_prefix: 'plive',
			status: 'trusted',
			last_used_at: new Date().toISOString()
		})
		.select('id')
		.single();
	check('fixture connected agent inserted', !callerError && Boolean(caller?.id), callerError);
	if (caller?.id) {
		const { error: logError } = await admin.from('onto_project_logs').insert({
			project_id: project.id,
			entity_type: 'task',
			entity_id: taskId,
			action: 'updated',
			changed_by: owner.userId,
			changed_by_actor_id: owner.actorId,
			change_source: 'agent_call',
			external_agent_caller_id: caller.id,
			after_data: { title: 'Book the venue for the launch' }
		});
		check('fixture agent edit logged', !logError, logError);
		const withAgent = (await live(mate))?.projects?.[project.id];
		const agentCard = withAgent?.cards?.find((card) => card.kind === 'connected_agent');
		check(
			'you see a teammate’s connected agent and what it touched, and can open its work (2026-12-06)',
			agentCard?.who === `${ownerFirst}’s Claude Code` &&
				agentCard?.doing === 'Updating task “Book the venue for the launch”' &&
				agentCard?.said === null &&
				agentCard?.open?.kind === 'agent_session',
			agentCard ?? withAgent
		);
		check('it counts as an agent working', withAgent?.working === 2, withAgent);
	}

	// 6b. Background jobs from the queue, named by the catalog: agent work shows while
	// it runs, quick helpers fold into one "just happened" line, plumbing never shows.
	// The running row is deleted within seconds, long before a worker would reclaim it.
	const { data: fixtureDoc, error: docError } = await admin
		.from('onto_documents')
		.insert({
			project_id: project.id,
			title: 'Vendor comparison',
			type_key: 'document.default',
			created_by: mate.actorId
		})
		.select('id')
		.single();
	check('fixture document inserted', !docError && Boolean(fixtureDoc?.id), docError);
	await dropQueuedJobs(admin, owner.userId, startedAt);
	await dropQueuedJobs(admin, mate.userId, startedAt);
	const nowIso = () => new Date().toISOString();
	const queueRow = (suffix, jobType, status, metadata, userId = mate.userId) => ({
		queue_job_id: `plive-${Date.now()}-${suffix}`,
		user_id: userId,
		job_type: jobType,
		status,
		metadata,
		scheduled_for: nowIso(),
		started_at: nowIso(),
		completed_at: status === 'completed' ? nowIso() : null
	});
	const { error: queueError } = await admin
		.from('queue_jobs')
		.insert([
			queueRow('fill', 'table_ai_fill', 'processing', { documentId: fixtureDoc?.id }),
			queueRow('t1', 'extract_task_entities', 'completed', { projectId: project.id }),
			queueRow('t2', 'extract_task_entities', 'completed', { projectId: project.id }),
			queueRow('t3', 'extract_task_entities', 'completed', { projectId: project.id }),
			queueRow('emoji', 'pick_project_emoji', 'completed', { projectId: project.id }),
			queueRow('search', 'embed_onto_entity', 'completed', { projectId: project.id }),
			queueRow(
				'theirs',
				'extract_task_entities',
				'completed',
				{ projectId: project.id },
				owner.userId
			)
		]);
	check('fixture queue jobs inserted', !queueError, queueError);
	const withJobs = (await live(mate))?.projects?.[project.id];
	const whos = (withJobs?.cards ?? []).map((card) => card.who);
	check(
		'a running table fill shows live, found through its document',
		withJobs?.cards?.some(
			(card) => card.who === 'Filling a table column' && card.state === 'working'
		),
		whos
	);
	check(
		'three task reads fold into one "just happened" line',
		whos.includes('Read 3 tasks for people, dates and links'),
		whos
	);
	check('a one-off helper gets its own line', whos.includes('Picked the tile emoji'), whos);
	check('plumbing never shows', !whos.some((who) => /search/i.test(who)), whos);
	const ownerSees = (await live(owner))?.projects?.[project.id];
	const ownerWhos = (ownerSees?.cards ?? []).map((card) => card.who);
	check(
		'a teammate sees the running job, marked as for its owner',
		ownerSees?.cards?.some(
			(card) =>
				card.who === 'Filling a table column' && card.doing === `BuildOS · for ${mateFirst}`
		),
		ownerSees?.cards
	);
	check(
		'a teammate sees only their own trail (one task read), not yours',
		ownerWhos.includes('Read a task for people, dates and links') &&
			!ownerWhos.includes('Picked the tile emoji'),
		ownerWhos
	);

	if (shotPrefix) await screenshots();
	await admin.from('queue_jobs').delete().like('queue_job_id', 'plive-%');

	// 7. "Hide me" removes the teammate at once, and check-ins stop counting.
	const hide = await mate.call('PATCH', '/api/live-work', { hidden: true });
	check('teammate hides', hide?.status < 300, hide);
	check(
		'teammate is gone for the owner',
		!(await live(owner))?.projects?.[project.id]?.people?.length
	);
	await here(mate);
	check(
		'a hidden person’s check-in is ignored',
		!(await live(owner))?.projects?.[project.id]?.people?.length
	);
	check('the teammate is told they are hidden', (await live(mate))?.hidden === true);
	await mate.call('PATCH', '/api/live-work', { hidden: false });
	await here(mate);
	check(
		'showing again brings them back',
		(await live(owner))?.projects?.[project.id]?.people?.length === 1
	);

	// 8. Closing the tab clears it.
	await here(mate, { leaving: true });
	check('leaving clears "here"', !(await live(owner))?.projects?.[project.id]?.people?.length);
} finally {
	await mate.call('PATCH', '/api/live-work', { hidden: false }).catch(() => undefined);
	if (!keep) {
		await sweep();
		await dropQueuedJobs(admin, owner.userId, startedAt);
		console.log('cleaned up');
	}
}

async function screenshots() {
	const { chromium } = await import('@playwright/test');
	// The headless stand-in when it is installed, so the person's own Chrome is left alone.
	const standIn = `${homedir()}/.local/bin/headless-chrome`;
	const browser = await chromium.launch(
		existsSync(standIn) ? { executablePath: standIn, headless: true } : {}
	);
	const open = async (who, width, height = 900) => {
		const context = await browser.newContext({ viewport: { width, height } });
		await context.addCookies(
			who.cookie.split('; ').map((pair) => {
				const at = pair.indexOf('=');
				return { name: pair.slice(0, at), value: pair.slice(at + 1), url: base };
			})
		);
		return { context, page: await context.newPage() };
	};
	// A test account that never finished setup gets the welcome popup and the cookie
	// bar; both sit on top of what we came to photograph.
	const clear = async (page) => {
		await page.waitForTimeout(1500);
		const later = page.getByRole('button', { name: "I'll do this later" });
		if (await later.isVisible().catch(() => false)) {
			await page.keyboard.press('Escape');
			await page.waitForTimeout(400);
			if (await later.isVisible().catch(() => false)) {
				await page.locator('.modal-root button[aria-label]').first().click();
			}
		}
		const cookies = page.getByRole('button', { name: 'Necessary only' });
		if (await cookies.isVisible().catch(() => false)) await cookies.click();
		await page.waitForTimeout(300);
	};
	const save = async (page, name, clip) => {
		await page.screenshot({ path: `${shotPrefix}-${name}.png`, ...(clip ? { clip } : {}) });
		console.log(`saved ${shotPrefix}-${name}.png`);
	};

	// Your Projects page (the person with the agents): strip, tile marks, hover card.
	await here(owner);
	{
		const { context, page } = await open(mate, 1280);
		await page.goto(`${base}/projects`, { waitUntil: 'domcontentloaded', timeout: 90000 });
		const tile = page.locator(`[data-tile-id="${project.id}"]`).first();
		await tile.waitFor({ timeout: 45000 });
		await page.locator('.live-mark, .live-people').first().waitFor({ timeout: 30000 });
		await clear(page);
		await save(page, 'you-projects');
		await tile.hover();
		await page.waitForTimeout(900);
		await save(page, 'you-projects-hover');
		await context.close();
	}

	// The project header pill, open, for each person and on a phone.
	for (const [who, label, width] of [
		[mate, 'you', 1280],
		[owner, 'teammate', 1280],
		[mate, 'you-phone', 390]
	]) {
		await here(who === owner ? mate : owner);
		const { context, page } = await open(who, width);
		await page.goto(`${base}/projects/${project.id}?view=overview`, {
			waitUntil: 'domcontentloaded',
			timeout: 90000
		});
		const pill = page.locator('button.pill').first();
		await pill.waitFor({ timeout: 45000 });
		await clear(page);
		await pill.click();
		await page.getByRole('dialog', { name: /right now/i }).waitFor({ timeout: 10000 });
		await page.waitForTimeout(900);
		await save(page, `project-pill-${label}`, { x: 0, y: 0, width, height: 620 });
		await context.close();
	}
	await browser.close();
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
