// apps/web/scripts/live-work-drill-e2e.mjs
//
// Drilling into the agents working on the Projects page (2026-12-06), against a running web
// server and the database it points at. Free: no model calls. Two accounts: the owner is the
// test account; the teammate (second test account) has an outside agent ("Claude") that has
// been reading the task lists of two shared projects and added one task, the way a real
// teammate's agent did on The Cadre.
//
//   node apps/web/scripts/live-work-drill-e2e.mjs [--base http://localhost:5173] [--keep]
//     [--screenshot /abs/path/prefix]
//
// Checks, through the API: the same agent in two projects carries one key and opens its
// work from both; the owner can load the teammate agent's work (reads, changes, a timeline)
// but never what it said; the teammate still sees their own agent's line; an agent whose
// person is not on the project shows nothing. With --screenshot, in headless Chromium as the
// owner: the line says "1 agent working", clicking it lists the agent, "See what it did" opens
// its work with a switch between the two projects, resting the mouse on a tile's dot opens
// that project's card, clicking the dot keeps it open, and its Open button opens the work.
// Cleans up unless --keep.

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

const PREFIX = 'PDRILL · ';
const CALLER_KEY = 'pdrill:';
let createdBuildosAgentId = null;
async function sweep() {
	const { data: callers } = await admin
		.from('external_agent_callers')
		.select('id')
		.like('caller_key', `${CALLER_KEY}%`);
	const ids = (callers ?? []).map((row) => row.id);
	if (ids.length) {
		await admin.from('agent_call_tool_executions').delete().in('external_agent_caller_id', ids);
		await admin.from('agent_call_sessions').delete().in('external_agent_caller_id', ids);
		await admin.from('external_agent_callers').delete().in('id', ids);
	}
	if (createdBuildosAgentId)
		await admin.from('user_buildos_agents').delete().eq('id', createdBuildosAgentId);
	await admin
		.from('onto_projects')
		.delete()
		.like('name', `${PREFIX}%`)
		.eq('created_by', owner.actorId);
}
await sweep();

const stamp = new Date().toISOString().slice(11, 16);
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
	const members = [
		{ project_id: data.id, actor_id: owner.actorId, role_key: 'owner', access: 'admin' }
	];
	if (withMate)
		members.push({
			project_id: data.id,
			actor_id: mate.actorId,
			role_key: 'editor',
			access: 'write'
		});
	await admin.from('onto_project_members').upsert(members, { onConflict: 'project_id,actor_id' });
	return data;
}

const MIN = 60_000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();

try {
	const cadre = await makeProject('Member club', true);
	const content = await makeProject('Content ops', true);
	const solo = await makeProject('Owner only', false);

	// The teammate's outside agent: a caller, one call session, and a morning of calls.
	const { data: caller, error: callerError } = await admin
		.from('external_agent_callers')
		.insert({
			user_id: mate.userId,
			provider: 'claude',
			caller_key: `${CALLER_KEY}${Date.now()}`,
			token_hash: `pdrill-${Date.now()}`,
			token_prefix: 'pdrill',
			status: 'trusted',
			last_used_at: new Date().toISOString(),
			metadata: { client_name: 'Claude' }
		})
		.select('id')
		.single();
	if (callerError) throw new Error(`caller: ${callerError.message}`);
	let { data: buildosAgent } = await admin
		.from('user_buildos_agents')
		.select('id')
		.eq('user_id', mate.userId)
		.limit(1)
		.maybeSingle();
	if (!buildosAgent) {
		const made = await admin
			.from('user_buildos_agents')
			.insert({ user_id: mate.userId, agent_handle: `pdrill-${Date.now()}` })
			.select('id')
			.single();
		if (made.error) throw new Error(`buildos agent: ${made.error.message}`);
		buildosAgent = made.data;
		createdBuildosAgentId = made.data.id;
	}
	const { data: callSession, error: sessionError } = await admin
		.from('agent_call_sessions')
		.insert({
			external_agent_caller_id: caller.id,
			user_buildos_agent_id: buildosAgent.id,
			user_id: mate.userId,
			status: 'ended'
		})
		.select('id')
		.single();
	if (sessionError) throw new Error(`call session: ${sessionError.message}`);

	const { data: task, error: taskError } = await admin
		.from('onto_tasks')
		.insert({
			project_id: cadre.id,
			title: `${PREFIX}Review the member app wireframes`,
			state_key: 'todo',
			created_by: mate.actorId
		})
		.select('id')
		.single();
	if (taskError) throw new Error(`task: ${taskError.message}`);

	const call = (op, projectId, msAgo, extra = {}) => ({
		agent_call_session_id: callSession.id,
		external_agent_caller_id: caller.id,
		user_id: mate.userId,
		op,
		status: 'succeeded',
		args: { project_id: projectId, ...(extra.args ?? {}) },
		entity_kind: extra.entity_kind ?? null,
		entity_id: extra.entity_id ?? null,
		created_at: ago(msAgo)
	});
	const calls = [];
	// Reading both task lists every 90 seconds for the last 45 minutes.
	for (let m = 45; m >= 0.5; m -= 1.5) {
		calls.push(call('onto.task.list', cadre.id, m * MIN));
		calls.push(call('onto.task.list', content.id, m * MIN + 2000));
	}
	calls.push(
		call('onto.task.create', cadre.id, 20 * MIN, { entity_kind: 'task', entity_id: task.id })
	);
	calls.push(
		call('agent.status.report', cadre.id, 3 * MIN, {
			args: { status: 'Private note: drafting the member app plan', done: false }
		})
	);
	const { error: callsError } = await admin.from('agent_call_tool_executions').insert(calls);
	check('fixture calls inserted', !callsError, callsError);

	// 1. The live view: one agent, one key, openable in both projects, never its line.
	const liveAll = (await owner.call('GET', '/api/live-work'))?.data?.live;
	const cards = [cadre.id, content.id].map((id) =>
		liveAll?.projects?.[id]?.cards?.find((card) => card.kind === 'connected_agent')
	);
	check(
		'the teammate’s agent shows in both projects',
		cards.every(Boolean),
		Object.keys(liveAll?.projects ?? {})
	);
	check(
		'it carries one key in both, so it counts once',
		cards[0]?.agentKey && cards[0]?.agentKey === cards[1]?.agentKey,
		cards.map((card) => card?.agentKey)
	);
	check(
		'it opens its work from either project, and its line stays private',
		cards.every((card) => card?.open?.kind === 'agent_session' && card?.said === null),
		cards
	);

	// 2. The agent's work as the owner sees it.
	const work = async (who, projectId) =>
		who.call(
			'GET',
			`/api/live-work/agent-session?project=${projectId}&agent=${encodeURIComponent(caller.id)}`
		);
	const seen = (await work(owner, cadre.id))?.data?.session;
	check(
		'the owner loads the teammate agent’s work',
		seen?.owner?.mine === false && Boolean(seen?.sessions?.length),
		seen
	);
	const newest = seen?.sessions?.[0];
	check(
		'it counts reads and changes, with a timeline',
		newest?.reads >= 30 && newest?.changes === 1 && newest?.beats?.length === 40,
		{ reads: newest?.reads, changes: newest?.changes, beats: newest?.beats?.length }
	);
	check(
		'what the teammate’s agent said never reaches the owner',
		seen?.said === null &&
			!JSON.stringify(seen ?? {}).includes('Private note') &&
			!newest?.steps?.some((step) => step.kind === 'status'),
		seen?.said
	);
	const own = (await work(mate, cadre.id))?.data?.session;
	check(
		'the teammate still sees their own agent’s line',
		own?.owner?.mine === true && own?.said?.text?.includes('Private note'),
		own?.said
	);
	const outside = await work(owner, solo.id);
	check(
		'an agent whose person is not on the project shows nothing',
		outside?.status === 404 || outside?.success === false,
		outside
	);

	if (shotPrefix) await screenshots({ cadre, content });
} finally {
	if (!keep) {
		await sweep();
		await dropQueuedJobs(admin, owner.userId, startedAt);
		await dropQueuedJobs(admin, mate.userId, startedAt);
		console.log('cleaned up');
	}
}

async function screenshots({ cadre, content }) {
	const { chromium } = await import('@playwright/test');
	const standIn = `${homedir()}/.local/bin/headless-chrome`;
	const browser = await chromium.launch(
		existsSync(standIn) ? { executablePath: standIn, headless: true } : {}
	);
	const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
	await context.addCookies(
		owner.cookie.split('; ').map((pair) => {
			const at = pair.indexOf('=');
			return { name: pair.slice(0, at), value: pair.slice(at + 1), url: base };
		})
	);
	const page = await context.newPage();
	const save = async (name) => {
		await page.screenshot({ path: `${shotPrefix}-${name}.png` });
		console.log(`saved ${shotPrefix}-${name}.png`);
	};
	const clear = async () => {
		await page.waitForTimeout(1500);
		const later = page.getByRole('button', { name: "I'll do this later" });
		if (await later.isVisible().catch(() => false)) await page.keyboard.press('Escape');
		const cookies = page.getByRole('button', { name: 'Necessary only' });
		if (await cookies.isVisible().catch(() => false)) await cookies.click();
		await page.waitForTimeout(300);
	};
	try {
		await page.goto(`${base}/projects`, { waitUntil: 'domcontentloaded', timeout: 90000 });
		const toggle = page.locator('.strip button.toggle');
		await toggle.waitFor({ timeout: 45000 });
		await clear();
		const line = (await toggle.innerText()).replace(/\s+/g, ' ');
		check('the line counts one agent and names it', /1 agent working/.test(line), line);
		await save('1-line');

		await toggle.click();
		const seeWork = page.getByRole('button', { name: /See what it did/ });
		await seeWork.first().waitFor({ timeout: 5000 });
		check('clicking the line lists the agent', (await seeWork.count()) === 1);
		await page.waitForTimeout(500);
		await save('2-list');

		await seeWork.first().click();
		const dialog = page.getByRole('dialog', { name: /What this agent did/ });
		await dialog.getByText(/Mostly reading/).waitFor({ timeout: 20000 });
		const chips = dialog.getByRole('group', { name: 'Working in' }).getByRole('button');
		check('its work opens with a switch between its two projects', (await chips.count()) === 2);
		check(
			'and the privacy line',
			await dialog
				.getByText(/stays private/)
				.isVisible()
				.catch(() => false)
		);
		await page.waitForTimeout(600);
		await save('3-work');
		await chips.nth(1).click();
		await dialog.getByText(/Only reading so far|Mostly reading/).waitFor({ timeout: 20000 });
		await page.waitForTimeout(500);
		await save('3b-work-other-project');
		await page.keyboard.press('Escape');
		await dialog.waitFor({ state: 'hidden', timeout: 5000 });
		await toggle.click();

		// The dot on the tile.
		const dot = page.locator(`[data-live-mark="${content.id}"]`).first();
		await dot.scrollIntoViewIfNeeded();
		await dot.hover();
		const card = page.getByRole('dialog', { name: /Working in/ });
		await card.waitFor({ timeout: 3000 });
		check('resting on the dot opens that project’s card', await card.isVisible());
		await page.waitForTimeout(400);
		await save('4-dot-hover');
		await page.mouse.move(5, 5);
		await card.waitFor({ state: 'hidden', timeout: 3000 }).catch(() => undefined);
		check('leaving the dot closes it', !(await card.isVisible().catch(() => false)));

		const cadreDot = page.locator(`[data-live-mark="${cadre.id}"]`).first();
		await cadreDot.click();
		await card.waitFor({ timeout: 3000 });
		await page.mouse.move(5, 5);
		await page.waitForTimeout(500);
		check(
			'clicking the dot keeps it open, and does not open the project',
			(await card.isVisible()) && new URL(page.url()).pathname === '/projects',
			page.url()
		);
		await save('5-dot-pinned');
		await page.keyboard.press('Escape');
		await card.waitFor({ state: 'hidden', timeout: 3000 }).catch(() => undefined);
		check(
			'Escape closes it and leaves the page as it was',
			!(await card.isVisible().catch(() => false)) &&
				new URL(page.url()).pathname === '/projects'
		);
		await cadreDot.click();
		await card.waitFor({ timeout: 3000 });
		await card.getByRole('button', { name: /Open/ }).first().click();
		await page
			.getByRole('dialog', { name: /What this agent did/ })
			.getByText(/reading/)
			.first()
			.waitFor({ timeout: 20000 });
		check('its Open button opens the agent’s work in that project', true);
		await page.waitForTimeout(500);
		await save('6-from-dot');
	} catch (error) {
		check('browser walk-through', false, String(error?.message ?? error));
		await save('error').catch(() => undefined);
	} finally {
		await browser.close();
	}
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
