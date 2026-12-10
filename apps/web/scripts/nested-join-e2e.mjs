// apps/web/scripts/nested-join-e2e.mjs
//
// Free two-account run for tasker 177 (see a nested project you're not in, ask to join),
// against a running web server and the database it points at. No model calls, no email
// (test addresses are listed as undeliverable).
//
//   node apps/web/scripts/nested-join-e2e.mjs --base http://localhost:5196 [--shots /abs/dir]
//
// The owner is the second test account and the member is the test account (the second
// account has never finished setup, so it gives; docs/testing/AGENT_GOTCHAS.md). The owner
// has a parent with three nested projects; the member is an editor of the parent only.
// Walks: locked rows (name only) → ask (twice: no double send) → owner sees it with the
// parent and role → approve unlocks → decline holds a week → cancel → hide → removed
// from the parent sees nothing. With --shots it also takes screenshots: the Nested
// projects tab (desktop and 390px phone), the ask box, the 403 page for a direct link,
// and the owner's request card. Cleans up.
import { mkdirSync } from 'node:fs';
import { createAdmin, readWebEnv, signInTestAccount } from './lib/test-accounts.mjs';

const env = readWebEnv();
const args = process.argv.slice(2);
const arg = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const base = arg('--base', 'http://localhost:5196');
const shots = arg('--shots', null);
const admin = createAdmin(env);
const PREFIX = 'NJE · ';

const owner = await signInTestAccount({ which: 'second', base, env, admin });
const member = await signInTestAccount({ which: 'main', base, env, admin });

let failures = 0;
function check(label, condition, detail) {
	if (condition) console.log(`  ✓ ${label}`);
	else {
		failures += 1;
		console.log(
			`  ✗ ${label}${detail ? `\n      ${JSON.stringify(detail).slice(0, 600)}` : ''}`
		);
	}
}

async function cleanup() {
	const { data } = await admin
		.from('onto_projects')
		.select('id')
		.like('name', `${PREFIX}%`)
		.eq('created_by', owner.actorId);
	const ids = (data ?? []).map((row) => row.id);
	if (!ids.length) return;
	const { data: requests } = await admin
		.from('people_requests')
		.select('id')
		.eq('kind', 'join_child')
		.in('project_id', ids);
	const requestIds = (requests ?? []).map((row) => row.id);
	if (requestIds.length) {
		await admin
			.from('user_notifications')
			.delete()
			.eq('user_id', owner.userId)
			.in('data->>request_id', requestIds);
		await admin
			.from('user_notifications')
			.delete()
			.eq('user_id', member.userId)
			.in('data->>request_id', requestIds);
		await admin.from('people_requests').delete().in('id', requestIds);
	}
	await admin.from('onto_project_members').delete().in('project_id', ids);
	// Nested ones first, then the parent.
	await admin.from('onto_projects').delete().in('id', ids).not('parent_project_id', 'is', null);
	const { error } = await admin.from('onto_projects').delete().in('id', ids);
	if (error) console.log(`cleanup: ${error.message}`);
}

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

const family = async (who, id) => who.call('GET', `/api/onto/projects/${id}/family`);
const lockedOf = (response) => response.data?.locked_children ?? [];
const lockedRow = (response, id) => lockedOf(response).find((row) => row.id === id);

await cleanup();
let exitCode = 0;
try {
	const hub = await project('The Cadre');
	const ops = await project('Content Operations');
	const hiring = await project('Hiring');
	const design = await project('Design');
	for (const child of [ops, hiring, design]) {
		const moved = await owner.call('PUT', `/api/onto/projects/${child}/parent`, {
			parent_project_id: hub
		});
		if (moved.status !== 200) throw new Error(`nest: ${moved.status} ${moved.error}`);
	}
	const { error: memberError } = await admin.from('onto_project_members').insert({
		project_id: hub,
		actor_id: member.actorId,
		role_key: 'editor',
		access: 'write',
		agent_access: 'read',
		added_by_actor_id: owner.actorId
	});
	if (memberError) throw new Error(`member: ${memberError.message}`);

	console.log('1. The member sees the nested projects, locked, name only');
	let seen = await family(member, hub);
	check('family loads', seen.status === 200, seen);
	check('no nested project opens', (seen.data?.children ?? []).length === 0, seen.data);
	check('three locked rows', lockedOf(seen).length === 3, lockedOf(seen));
	check(
		'a locked row carries name, owner and request only',
		JSON.stringify(Object.keys(lockedRow(seen, ops) ?? {}).sort()) ===
			JSON.stringify(['id', 'name', 'owner_name', 'request']),
		lockedRow(seen, ops)
	);
	check('the member owns none', (seen.data?.owned_children ?? []).length === 0);
	const direct = await member.call('GET', `/api/onto/projects/${ops}/join-request`);
	check(
		'a direct link explains it is nested in The Cadre',
		direct.data?.status === 'locked' && direct.data?.parent_name === `${PREFIX}The Cadre`,
		direct
	);

	if (shots) await screenshots('before', { hub, ops });

	console.log('2. Ask to join (no double send)');
	let asked = await member.call('POST', `/api/onto/projects/${ops}/join-request`, {
		note: 'I’d like to help with the YouTube side'
	});
	check('sent', asked.data?.status === 'sent', asked);
	check(
		'says who it went to',
		/Request sent to BuildOS Test 2/.test(asked.data?.message ?? ''),
		asked.data
	);
	asked = await member.call('POST', `/api/onto/projects/${ops}/join-request`, {});
	check('asking again does not send twice', asked.data?.status === 'already_pending', asked);
	seen = await family(member, hub);
	check('the row reads Requested', lockedRow(seen, ops)?.request === 'pending');

	console.log('3. The owner answers where requests already live');
	let inbox = await owner.call('GET', '/api/people/requests');
	const opsRequest = (inbox.data?.incoming ?? []).find(
		(row) => row.kind === 'join_child' && row.project?.id === ops
	);
	check(
		'owner sees the request with the parent and the member’s role',
		opsRequest?.parent?.name === `${PREFIX}The Cadre` &&
			opsRequest?.parent?.role === 'editor' &&
			opsRequest?.role_requested === 'editor' &&
			opsRequest?.note === 'I’d like to help with the YouTube side',
		opsRequest
	);
	const { data: bell } = await admin
		.from('user_notifications')
		.select('title')
		.eq('user_id', owner.userId)
		.eq('data->>request_id', opsRequest?.id ?? '');
	check(
		'owner got a bell notification',
		bell?.[0]?.title === `BuildOS Test asked to join ${PREFIX}Content Operations`,
		bell
	);
	if (shots) await screenshots('owner', { hub, ops });

	const approved = await owner.call('POST', `/api/people/requests/${opsRequest?.id}/decide`, {
		decision: 'approve',
		grants: [{ project_id: ops, role: 'viewer', agent_access: 'read' }]
	});
	check('owner lets them in (as a viewer)', approved.data?.status === 'approved', approved);
	seen = await family(member, hub);
	check(
		'the row unlocks',
		(seen.data?.children ?? []).some((child) => child.id === ops) && !lockedRow(seen, ops),
		seen.data
	);
	const { data: welcome } = await admin
		.from('user_notifications')
		.select('title')
		.eq('user_id', member.userId)
		.eq('data->>request_id', opsRequest?.id ?? '');
	check(
		'the member hears back',
		/shared .*Content Operations with you/.test(welcome?.[0]?.title ?? ''),
		welcome
	);

	console.log('4. Decline holds for a week');
	await member.call('POST', `/api/onto/projects/${hiring}/join-request`, {});
	inbox = await owner.call('GET', '/api/people/requests');
	const hiringRequest = (inbox.data?.incoming ?? []).find((row) => row.project?.id === hiring);
	const declined = await owner.call('POST', `/api/people/requests/${hiringRequest?.id}/decide`, {
		decision: 'decline'
	});
	check('owner says not now', declined.data?.status === 'declined', declined);
	seen = await family(member, hub);
	check('the row says not now', lockedRow(seen, hiring)?.request === 'declined');
	asked = await member.call('POST', `/api/onto/projects/${hiring}/join-request`, {});
	check('no re-ask for a week', asked.data?.status === 'declined_recently', asked);

	console.log('5. Cancel');
	await member.call('POST', `/api/onto/projects/${design}/join-request`, {});
	const canceled = await member.call('DELETE', `/api/onto/projects/${design}/join-request`);
	check('canceled', canceled.data?.status === 'canceled', canceled);
	seen = await family(member, hub);
	check('the row offers Ask to join again', lockedRow(seen, design)?.request === null);
	inbox = await owner.call('GET', '/api/people/requests');
	check(
		'gone from the owner’s list',
		!(inbox.data?.incoming ?? []).some((row) => row.project?.id === design)
	);

	console.log('6. The owner hides one');
	const ownerView = await family(owner, hub);
	check(
		'the owner sees the hide switch on all three',
		(ownerView.data?.owned_children ?? []).length === 3,
		ownerView.data?.owned_children
	);
	const hid = await owner.call('PUT', `/api/onto/projects/${design}/nest-visibility`, {
		hidden: true
	});
	check('hidden', hid.data?.hidden === true, hid);
	const memberHide = await member.call('PUT', `/api/onto/projects/${hiring}/nest-visibility`, {
		hidden: true
	});
	check('only the owner can hide', memberHide.status === 403, memberHide);
	seen = await family(member, hub);
	check('the member no longer sees it', !lockedRow(seen, design), lockedOf(seen));
	const hiddenDirect = await member.call('GET', `/api/onto/projects/${design}/join-request`);
	check(
		'a direct link to it explains nothing',
		hiddenDirect.data?.status === 'none',
		hiddenDirect
	);

	if (shots) await screenshots('after', { hub, ops, hiring, design });

	console.log('7. Not in the parent: nothing');
	await admin
		.from('onto_project_members')
		.update({ removed_at: new Date().toISOString() })
		.eq('project_id', hub)
		.eq('actor_id', member.actorId);
	seen = await family(member, hub);
	check('family is refused', seen.status === 403, seen);
	const outside = await member.call('GET', `/api/onto/projects/${hiring}/join-request`);
	check('no locked state', outside.data?.status === 'none', outside);
	asked = await member.call('POST', `/api/onto/projects/${hiring}/join-request`, {});
	check('cannot ask', asked.data?.status === 'not_found', asked);
} catch (error) {
	console.error(error);
	exitCode = 1;
} finally {
	await cleanup();
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures || exitCode ? 1 : 0);

// ---------------------------------------------------------------------------
async function screenshots(stage, ids) {
	mkdirSync(shots, { recursive: true });
	const { chromium, devices } = await import('@playwright/test');
	const browser = await chromium.launch();
	const cookiesOf = (who) =>
		who.cookie.split('; ').map((pair) => {
			const i = pair.indexOf('=');
			return {
				name: pair.slice(0, i),
				value: pair.slice(i + 1),
				url: base
			};
		});
	const open = async (who, device) => {
		const context = await browser.newContext(
			device ?? { viewport: { width: 1280, height: 860 } }
		);
		await context.addCookies(cookiesOf(who));
		await context.route('**/api/daily-briefs/ensure-today', (route) => route.abort());
		return context;
	};
	const nestedTab = async (page) => {
		const tab = page.locator('#workspace-tab-nested');
		await tab.waitFor({ timeout: 30000 });
		// The second test account never finished setup; its setup window opens over the page
		// and doesn't close on Escape. Hide it for the picture.
		await page.addStyleTag({ content: '.modal-root{display:none!important}' });
		await tab.dispatchEvent('click');
		await page.locator('[data-locked-project], .dk-row').first().waitFor({ timeout: 15000 });
		await page.waitForTimeout(600);
	};
	try {
		if (stage === 'before') {
			for (const [name, device] of [
				['desktop', null],
				['phone', devices['iPhone 13']]
			]) {
				const context = await open(member, device);
				const page = await context.newPage();
				await page.goto(`${base}/?open=project:${ids.hub}`, {
					waitUntil: 'domcontentloaded'
				});
				await nestedTab(page);
				await page.screenshot({ path: `${shots}/1-member-nested-tab-${name}.png` });
				if (name === 'phone') {
					const row = page.locator(`[data-locked-project="${ids.ops}"]`);
					const box = await row.boundingBox();
					check(
						'the locked row fits at 390px',
						box && box.x >= 0 && box.x + box.width <= 390,
						box
					);
					await row.getByRole('button', { name: /Ask to join/ }).click();
					await page.waitForTimeout(300);
					await page.screenshot({ path: `${shots}/2-member-ask-box-phone.png` });
				}
				await context.close();
			}
			const context = await open(member);
			const page = await context.newPage();
			await page.goto(`${base}/projects/${ids.ops}`, { waitUntil: 'domcontentloaded' });
			await page.getByText(/You’re not in/).waitFor({ timeout: 30000 });
			await page.waitForTimeout(400);
			await page.screenshot({ path: `${shots}/3-member-direct-link-403.png` });
			await context.close();
		} else if (stage === 'owner') {
			const context = await open(owner);
			const page = await context.newPage();
			await page.goto(`${base}/profile?tab=people#requests`, {
				waitUntil: 'domcontentloaded'
			});
			await page
				.getByText(/Asked to join/)
				.first()
				.waitFor({ timeout: 30000 });
			await page
				.getByText(/Asked to join/)
				.first()
				.scrollIntoViewIfNeeded();
			await page.waitForTimeout(400);
			await page.screenshot({ path: `${shots}/4-owner-request-card.png` });
			await context.close();
		} else {
			let context = await open(member);
			let page = await context.newPage();
			await page.goto(`${base}/?open=project:${ids.hub}`, { waitUntil: 'domcontentloaded' });
			await nestedTab(page);
			await page.screenshot({ path: `${shots}/5-member-after-answers.png` });
			await context.close();
			context = await open(owner);
			page = await context.newPage();
			await page.goto(`${base}/?open=project:${ids.hub}`, { waitUntil: 'domcontentloaded' });
			await nestedTab(page);
			await page.locator(`.dk-row[data-drag-id="${ids.hiring}"]`).hover({ force: true });
			await page.waitForTimeout(300);
			await page.screenshot({ path: `${shots}/6-owner-hide-switch.png` });
			await context.close();
		}
	} catch (error) {
		console.log(`  (screenshots ${stage} failed: ${error.message})`);
	} finally {
		await browser.close();
	}
}
