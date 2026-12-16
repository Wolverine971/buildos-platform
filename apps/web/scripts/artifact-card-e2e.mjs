// apps/web/scripts/artifact-card-e2e.mjs
//
// The artifact card (an interactive page drafted in chat), saved and undone for real: a
// running web server, the database it points at, the test accounts signed in as themselves,
// and a real browser. Free: no model calls. The page on the card is written by this script
// (a sample page from the artifact lab), so it checks everything that happens AFTER the page
// writer: the card in the chat, the lock around the page, Save, the saved artifact in a
// window over the chat, the project's Artifacts shelf, versions, the full-size page, Undo,
// and who is allowed to do what.
//
//   node apps/web/scripts/artifact-card-e2e.mjs [--base http://localhost:5173] [--keep]
//        [--shots <dir>] [--body <file> --data <file>]
//
// --shots saves screenshots (card on desktop and phone, saved card, full-size page).
// --body / --data swap in another page body and its data (for example one a model wrote).
// Everything it makes is deleted at the end unless --keep.

import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	artifactTextHash,
	buildProposalCardEnvelopeV1
} from '@buildos/shared-agent-ops/chat-cards/proposal-card';
import {
	applyArtifactEdits,
	extractArtifactPage,
	lintArtifactBody,
	outlineArtifactBody
} from '@buildos/shared-agent-ops/artifacts';
import { CASES } from './artifact-lab/cases.mjs';
import {
	createAdmin,
	dropQueuedJobs,
	readWebEnv,
	signInTestAccount
} from './lib/test-accounts.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const env = readWebEnv();
const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const base = flag('--base') ?? 'http://localhost:5173';
const keep = args.includes('--keep');
const shots = flag('--shots');
const admin = createAdmin(env);

let failures = 0;
function check(label, ok, detail) {
	console.log(
		`${ok ? '✓' : '✗'} ${label}${ok || detail === undefined ? '' : ` (${JSON.stringify(detail).slice(0, 500)})`}`
	);
	if (!ok) failures++;
}

// The page: a sample from the lab, or the files named on the command line.
const sample = extractArtifactPage(
	readFileSync(join(HERE, 'artifact-lab', 'fixtures', 'status.txt'), 'utf8')
);
const BODY = flag('--body') ? readFileSync(flag('--body'), 'utf8').trim() : sample.body;
const DATA_JSON = flag('--data')
	? JSON.stringify(JSON.parse(readFileSync(flag('--data'), 'utf8')))
	: JSON.stringify(CASES['project-status'].data.A);
const lint = lintArtifactBody(BODY);
if (lint.blocking.length)
	throw new Error(`the sample page fails the page checks: ${lint.blocking[0]}`);
// A change, made the way the editor makes one: the first heading gets a new line under it.
const firstHeading = /<h1[^>]*>[\s\S]*?<\/h1>/.exec(BODY)?.[0];
if (!firstHeading) throw new Error('the sample page has no <h1>');
const CHANGED = applyArtifactEdits(
	BODY,
	`<<<<<<< SEARCH\n${firstHeading}\n=======\n${firstHeading}\n<p class="muted" id="e2e-change">Changed in chat.</p>\n>>>>>>> REPLACE\nEND_OF_PAGE`
);
if (!CHANGED.ok) throw new Error(`could not make the changed page: ${CHANGED.problems[0]}`);

const startedAt = new Date().toISOString();
const owner = await signInTestAccount({ which: 'main', base, env, admin });
const mate = await signInTestAccount({ which: 'second', base, env, admin });
console.log('accounts ready');

const PREFIX = 'PARTIFACT · ';
const TOOL = 'draft_artifact';
const TITLE = 'Relaunch status';
const sessions = [];

/**
 * Removes this script's chats and project. A chat is deleted through the app's own "delete
 * chat" (as the person who owns it): the database protects the ledger of card clicks from any
 * other delete, so a plain admin delete leaves the chat behind.
 */
async function sweep() {
	for (const user of [owner, mate]) {
		const { data: old } = await admin
			.from('chat_sessions')
			.select('id')
			.eq('user_id', user.userId)
			.like('title', `${PREFIX}%`);
		for (const row of old ?? []) {
			const deleted = await user.call('DELETE', `/api/chat/sessions/${row.id}`);
			if (deleted.status >= 400)
				console.log(
					`could not delete test chat ${row.id}: ${deleted.status} ${deleted.error}`
				);
		}
	}
	// Deleting the project deletes its artifacts and their versions with it.
	await admin
		.from('onto_projects')
		.delete()
		.like('name', `${PREFIX}%`)
		.eq('created_by', owner.actorId);
}
await sweep();

const stamp = new Date().toISOString().slice(0, 16);
const { data: project, error: projectError } = await admin
	.from('onto_projects')
	.insert({
		name: `${PREFIX}Cafe relaunch ${stamp}`,
		type_key: 'project.base',
		created_by: owner.actorId
	})
	.select('id, name')
	.single();
if (projectError) throw new Error(`project: ${projectError.message}`);
await admin.from('onto_project_members').upsert(
	[
		{ project_id: project.id, actor_id: owner.actorId, role_key: 'owner', access: 'admin' },
		{ project_id: project.id, actor_id: mate.actorId, role_key: 'viewer', access: 'read' }
	],
	{ onConflict: 'project_id,actor_id' }
);
console.log('project ready');

/**
 * A chat with one finished turn whose tool result is an artifact card, stored the way the
 * worker stores it: the card on the tool row, the page text beside it.
 */
async function makeCard(user, { body, title = TITLE, sessionId = null, extra = {}, argumentsOf }) {
	const newSession = !sessionId;
	sessionId ??= randomUUID();
	const turnId = randomUUID();
	const cardId = randomUUID();
	if (newSession) {
		sessions.push(sessionId);
		const session = await admin.from('chat_sessions').insert({
			id: sessionId,
			user_id: user.userId,
			context_type: 'project',
			entity_id: project.id,
			status: 'active',
			title: `${PREFIX}status page`,
			// A project lists a chat under "recent chats" only once it has messages.
			message_count: 2,
			last_message_at: new Date().toISOString()
		});
		if (session.error) throw new Error(`session: ${session.error.message}`);
	}
	const asked = await admin
		.from('chat_messages')
		.insert({
			session_id: sessionId,
			user_id: user.userId,
			role: 'user',
			content:
				extra.base_card_id || extra.artifact_id
					? 'Add a note under the title.'
					: 'Make me a status page for this project.'
		})
		.select('id')
		.single();
	if (asked.error) throw new Error(`message: ${asked.error.message}`);
	const answered = await admin
		.from('chat_messages')
		.insert({
			session_id: sessionId,
			user_id: user.userId,
			role: 'assistant',
			content:
				'Here is the page. Save it to the project if it looks right, or tell me what to change.'
		})
		.select('id')
		.single();
	if (answered.error) throw new Error(`message: ${answered.error.message}`);
	const turn = await admin.from('chat_turn_runs').insert({
		id: turnId,
		session_id: sessionId,
		user_id: user.userId,
		context_type: 'project',
		request_message: 'fixture',
		stream_run_id: randomUUID(),
		status: 'completed',
		finished_at: new Date().toISOString(),
		// Worker turns always carry a generation; the click's ledger row requires one.
		execution_generation: 1,
		project_id: project.id,
		assistant_message_id: answered.data.id
	});
	if (turn.error) throw new Error(`turn: ${turn.error.message}`);
	const payload = {
		version: 1,
		project: { id: project.id, name: project.name },
		title,
		mode: 'new',
		draft_id: cardId,
		artifact_id: null,
		base_version: null,
		base_card_id: null,
		request: 'A status page I can scan in ten seconds.',
		data_source: 'project',
		body_hash: artifactTextHash(body),
		data_hash: artifactTextHash(DATA_JSON),
		body_chars: body.length,
		sections: outlineArtifactBody(body),
		notes: [],
		written_at: new Date().toISOString(),
		...extra
	};
	const envelope = buildProposalCardEnvelopeV1({
		kind: 'artifact',
		cardId,
		sessionId,
		proposedAt: new Date(),
		payload,
		message: 'The page is ready on a card.'
	});
	const row = await admin.from('chat_tool_executions').insert({
		id: cardId,
		session_id: sessionId,
		turn_run_id: turnId,
		message_id: answered.data.id,
		tool_name: TOOL,
		success: true,
		arguments: argumentsOf ?? { title, brief: payload.request },
		result: JSON.parse(
			JSON.stringify({
				...envelope,
				card_details: { version: 1, title, body, data_json: DATA_JSON }
			})
		)
	});
	if (row.error) throw new Error(`card: ${row.error.message}`);
	return { cardId, sessionId, payload };
}

const click = (user, card, body) =>
	user.call('POST', `/api/chat/proposal-cards/${card.cardId}`, {
		session_id: card.sessionId,
		...body
	});
const undo = (user, card) =>
	user.call('POST', `/api/chat/proposal-cards/${card.cardId}/undo`, {
		session_id: card.sessionId
	});
const detailsOf = (user, card) =>
	user.call(
		'GET',
		`/api/chat/proposal-cards/${card.cardId}/details?session_id=${card.sessionId}`
	);
const artifactRow = async (id) =>
	(await admin.from('onto_artifacts').select('*').eq('id', id).maybeSingle()).data;
const versionsOf = async (id) =>
	(
		await admin
			.from('onto_artifact_versions')
			.select('number, title, body, data, change_source, restore_of_version, source_card_id')
			.eq('artifact_id', id)
			.order('number')
	).data ?? [];

const { chromium } = await import('@playwright/test');
// The unbundled dev build is heavy: more memory, and a fresh tab per step (AGENT_GOTCHAS).
const browser = await chromium.launch({ args: ['--js-flags=--max-old-space-size=4096'] });
const cookiesOf = (user) =>
	user.cookie.split('; ').map((pair) => {
		const i = pair.indexOf('=');
		return { name: pair.slice(0, i), value: pair.slice(i + 1), url: base };
	});
const shot = async (target, name) => {
	if (!shots) return;
	mkdirSync(shots, { recursive: true });
	await target.screenshot({ path: join(shots, name) });
};
/**
 * A project's earlier chats are listed on its Activity tab. The dev build takes a while to
 * wake up, and a click before that does nothing, so the tab is clicked until its panel shows.
 */
async function reopenChat(target) {
	const tab = target.locator('#workspace-tab-activity');
	await tab.waitFor({ timeout: 60000 });
	const reopen = target
		.getByRole('button', { name: `Reopen chat: ${PREFIX}status page` })
		.first();
	for (let attempt = 0; attempt < 15; attempt++) {
		await tab.click({ timeout: 10000 }).catch(() => {});
		if (await reopen.isVisible().catch(() => false)) break;
		await target.waitForTimeout(2000);
	}
	await reopen.click({ timeout: 15000 });
}

/** The text of the page inside both locked frames. */
const pageText = (scope, selector) =>
	scope
		.frameLocator('[data-testid="artifact-frame"] iframe')
		.frameLocator('iframe#page')
		.locator(selector)
		.first()
		.innerText({ timeout: 20000 });

try {
	// ---- 1. The page text is served only to the person whose chat made the card ----------
	const first = await makeCard(owner, { body: BODY });
	const mine = await detailsOf(owner, first);
	check('the owner is served the page for their card', mine.data?.details?.body === BODY, mine);
	const theirs = await detailsOf(mate, first);
	check("a teammate cannot read someone else's card", theirs.status === 404, theirs);

	// ---- 2. The card in the chat, in a real browser -------------------------------------
	const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
	await context.addCookies(cookiesOf(owner));
	const page = await context.newPage();
	const consoleErrors = [];
	page.on('pageerror', (error) => consoleErrors.push(String(error.message).slice(0, 200)));
	await page.goto(`${base}/projects/${project.id}`, {
		waitUntil: 'domcontentloaded',
		timeout: 90000
	});
	try {
		await reopenChat(page);
	} catch (error) {
		// Say what the page showed instead, so the failure can be read without a rerun.
		const listed = await owner.call('GET', `/api/onto/projects/${project.id}/recent-chats`);
		console.log('recent chats the server lists:', JSON.stringify(listed).slice(0, 600));
		console.log('page address:', page.url());
		console.log(
			'buttons on the page:',
			(await page.getByRole('button').allInnerTexts())
				.map((t) => t.trim().slice(0, 40))
				.filter(Boolean)
				.slice(0, 40)
		);
		await shot(page, 'debug-project-page.png');
		throw error;
	}
	const card = page.locator('[data-card-kind="artifact"]').first();
	await card.waitFor({ timeout: 60000 });
	await card
		.locator('[data-testid="artifact-frame"][data-status="ready"]')
		.waitFor({ timeout: 30000 });
	check('the card shows in the chat and its page starts', true);
	const outer = card.locator('[data-testid="artifact-frame"] iframe');
	check(
		'the frame is locked: scripts only, nothing else',
		(await outer.getAttribute('sandbox')) === 'allow-scripts',
		await outer.getAttribute('sandbox')
	);
	check('the frame has no address of its own', (await outer.getAttribute('src')) === null);
	const heading = await pageText(card, 'h1');
	check('the page inside filled itself in from the data', heading.trim().length > 0, heading);
	check(
		'the card says it is a draft and offers Save and Discard',
		(await card.getByRole('button', { name: 'Save to project' }).isVisible()) &&
			(await card.getByRole('button', { name: 'Discard' }).isVisible()) &&
			// The small label is shown in capitals.
			(await card.innerText()).toLowerCase().includes('draft artifact')
	);
	check(
		'nothing is in the project yet',
		(await admin.from('onto_artifacts').select('id').eq('project_id', project.id)).data
			?.length === 0
	);
	await card.scrollIntoViewIfNeeded();
	await shot(card, 'card-draft-desktop.png');

	// The same card on a phone.
	const phone = await browser.newContext({
		viewport: { width: 400, height: 820 },
		isMobile: true,
		hasTouch: true
	});
	await phone.addCookies(cookiesOf(owner));
	const phonePage = await phone.newPage();
	await phonePage.goto(`${base}/projects/${project.id}`, {
		waitUntil: 'domcontentloaded',
		timeout: 90000
	});
	try {
		await reopenChat(phonePage);
		const phoneCard = phonePage.locator('[data-card-kind="artifact"]').first();
		await phoneCard
			.locator('[data-testid="artifact-frame"][data-status="ready"]')
			.waitFor({ timeout: 60000 });
		const box = await phoneCard.boundingBox();
		check('on a phone the card fits the screen', Boolean(box) && box.width <= 400, box);
		await phoneCard.scrollIntoViewIfNeeded();
		await shot(phoneCard, 'card-draft-phone.png');
	} catch (error) {
		check('on a phone the card shows in the chat', false, String(error.message).split('\n')[0]);
	}
	await phone.close();

	// ---- 3. Save: the click puts it in the project, once --------------------------------
	await card.getByRole('button', { name: 'Save to project' }).click();
	await card.locator('[data-testid="proposal-card-result"]').waitFor({ timeout: 30000 });
	const resultLine = await card.locator('[data-testid="proposal-card-result"]').innerText();
	check(
		'the card says it was saved',
		resultLine.includes(`Saved to ${project.name}`),
		resultLine
	);
	const saved =
		(await admin.from('onto_artifacts').select('*').eq('project_id', project.id)).data ?? [];
	check('one artifact is in the project', saved.length === 1, saved.length);
	const artifactId = saved[0]?.id;
	let versions = await versionsOf(artifactId);
	check(
		'version 1 holds the page the card showed, and the saver',
		versions.length === 1 &&
			versions[0].body === BODY &&
			versions[0].source_card_id === first.cardId &&
			saved[0].created_by === owner.actorId,
		{ versions: versions.length }
	);
	check(
		'the data kept the order it was drafted with',
		JSON.stringify(versions[0]?.data) === DATA_JSON
	);
	await shot(card, 'card-saved-desktop.png');

	// Open on the saved card shows it in a window over the chat; closing it leaves the chat
	// exactly where it was.
	const addressBefore = page.url();
	await card.getByTestId('artifact-card-open').click();
	const chatWindow = page.getByTestId('artifact-window');
	await chatWindow.waitFor({ timeout: 30000 });
	await chatWindow
		.locator('[data-testid="artifact-frame"][data-status="ready"]')
		.waitFor({ timeout: 30000 });
	check(
		'Open on the saved card shows the saved artifact in a window over the chat',
		(await chatWindow.getByTestId('artifact-version-line').innerText()).includes(
			'Version 1 of 1'
		) && page.url() === addressBefore,
		page.url()
	);
	check(
		'the window offers its own page, in a new tab',
		(await chatWindow.getByTestId('artifact-open-page').getAttribute('target')) === '_blank'
	);
	await shot(page, 'card-open-window.png');
	await page.keyboard.press('Escape');
	await chatWindow.waitFor({ state: 'detached', timeout: 15000 }).catch(() => {});
	check(
		'closing the window puts you back in the chat',
		(await page.getByTestId('artifact-window').count()) === 0 && (await card.isVisible())
	);
	const again = await click(owner, first, { choice: 'apply' });
	check(
		'a second click saves nothing twice',
		again.status === 200 && (await versionsOf(artifactId)).length === 1,
		again
	);

	// ---- 4. A change builds on it: the next version, not a second copy -------------------
	// Drafted as a change to the saved page.
	const second = await makeCard(owner, {
		body: CHANGED.body,
		sessionId: first.sessionId,
		extra: {
			mode: 'revision',
			artifact_id: artifactId,
			base_version: 1,
			base_card_id: first.cardId,
			request: 'Add a note under the title.'
		},
		argumentsOf: { based_on: first.cardId, change: 'Add a note under the title.' }
	});
	const savedSecond = await click(owner, second, { choice: 'apply' });
	check(
		'a change saves as version 2',
		savedSecond.data?.resolution?.receipt?.version === 2,
		savedSecond
	);
	// Drafted on a draft (as if before anything was saved): still lands on the same artifact.
	const third = await makeCard(owner, {
		body: `${CHANGED.body}\n<!-- third -->`,
		sessionId: first.sessionId,
		extra: { base_card_id: second.cardId, request: 'One more tweak.' },
		argumentsOf: { based_on: second.cardId, change: 'One more tweak.' }
	});
	const savedThird = await click(owner, third, { choice: 'apply' });
	check(
		'a draft built on a saved draft becomes version 3 of the same artifact',
		savedThird.data?.resolution?.receipt?.artifact_id === artifactId &&
			savedThird.data?.resolution?.receipt?.version === 3,
		savedThird
	);
	check(
		'still one artifact in the project',
		((await admin.from('onto_artifacts').select('id').eq('project_id', project.id)).data ?? [])
			.length === 1
	);

	// ---- 5. The full-size page and its versions ----------------------------------------
	await page.close();
	const page2 = await context.newPage();
	page2.on('pageerror', (error) => consoleErrors.push(String(error.message).slice(0, 200)));
	await page2.goto(`${base}/artifacts/${artifactId}`, {
		waitUntil: 'domcontentloaded',
		timeout: 90000
	});
	await page2
		.locator('[data-testid="artifact-frame"][data-status="ready"]')
		.waitFor({ timeout: 30000 });
	check(
		'the full-size page opens on the current version',
		(await page2.locator('[data-testid="artifact-version-line"]').innerText()).includes(
			'Version 3 of 3'
		)
	);
	check(
		'it lists all three versions',
		(await page2.locator('[data-testid="artifact-versions"] li').count()) === 3
	);
	check(
		'the change is on the page',
		(await pageText(page2, '#e2e-change')).includes('Changed in chat.')
	);
	await shot(page2, 'artifact-page-desktop.png');
	await page2
		.locator('[data-testid="artifact-versions"] button', { hasText: 'Version 1' })
		.click();
	await page2.locator('[data-testid="artifact-old-version"]').waitFor({ timeout: 20000 });
	await page2
		.locator('[data-testid="artifact-frame"][data-status="ready"]')
		.waitFor({ timeout: 30000 });
	check(
		'an older version opens without the later change',
		(await page2.locator('#e2e-change').count()) === 0 &&
			(await page2
				.frameLocator('[data-testid="artifact-frame"] iframe')
				.frameLocator('iframe#page')
				.locator('#e2e-change')
				.count()) === 0
	);
	await shot(page2, 'artifact-page-old-version.png');
	await page2.locator('[data-testid="artifact-make-current"]').click();
	await page2
		.locator('[data-testid="artifact-version-line"]', { hasText: 'Version 4 of 4' })
		.waitFor({ timeout: 30000 });
	versions = await versionsOf(artifactId);
	check(
		'bringing version 1 back makes version 4, a copy, and overwrites nothing',
		versions.length === 4 &&
			versions[3].body === BODY &&
			versions[3].restore_of_version === 1 &&
			versions[3].change_source === 'restore' &&
			versions[2].body.includes('third'),
		versions.map((v) => v.number)
	);

	// ---- 5b. The project's Knowledge base lists it and opens it in a window ----------------
	// A fresh tab: the dev build is heavy and a long-lived tab can crash (AGENT_GOTCHAS).
	const projectPage = await context.newPage();
	projectPage.on('pageerror', (error) => consoleErrors.push(String(error.message).slice(0, 200)));
	await projectPage.goto(`${base}/?open=project:${project.id}`, {
		waitUntil: 'domcontentloaded',
		timeout: 90000
	});
	const docsTab = projectPage.locator('#workspace-tab-docs');
	await docsTab.waitFor({ timeout: 60000 });
	const shelfItem = projectPage.getByTestId('artifact-shelf-item').first();
	for (let attempt = 0; attempt < 15; attempt++) {
		await docsTab.click({ timeout: 10000 }).catch(() => {});
		if (await shelfItem.isVisible().catch(() => false)) break;
		await projectPage.waitForTimeout(2000);
	}
	const shelfText = await shelfItem.innerText().catch(() => '');
	check(
		'the Knowledge base lists the artifact with its current version',
		shelfText.includes(TITLE) && shelfText.includes('Version 4'),
		shelfText
	);
	await shot(projectPage, 'project-artifacts-shelf.png');
	await shelfItem.click();
	const projectWindow = projectPage.getByTestId('artifact-window');
	await projectWindow
		.locator('[data-testid="artifact-frame"][data-status="ready"]')
		.waitFor({ timeout: 30000 });
	check(
		'it opens in a window over the project',
		(await projectWindow.getByTestId('artifact-version-line').innerText()).includes(
			'Version 4 of 4'
		)
	);
	await projectWindow
		.locator('[data-testid="artifact-versions"] button', { hasText: 'Version 2' })
		.click();
	await projectWindow.getByTestId('artifact-old-version').waitFor({ timeout: 20000 });
	check(
		'an older version opens in the same window',
		(await projectWindow.getByTestId('artifact-version-line').innerText()).includes(
			'Version 2 of 4'
		)
	);
	await shot(projectPage, 'project-artifact-window.png');
	await projectPage.keyboard.press('Escape');
	await projectPage.close();

	// ---- 6. Undo ------------------------------------------------------------------------
	const lateUndo = await undo(owner, third);
	check(
		'undo of a save that is no longer the newest changes nothing and says so',
		lateUndo.data?.undo?.outcome === 'stale' && (await versionsOf(artifactId)).length === 4,
		lateUndo
	);
	const solo = await makeCard(owner, { body: BODY, title: 'Second page' });
	const soloSaved = await click(owner, solo, { choice: 'apply' });
	const soloId = soloSaved.data?.resolution?.receipt?.artifact_id;
	check(
		'a separate page saves as its own artifact',
		Boolean(soloId) && soloId !== artifactId,
		soloSaved
	);
	const soloUndone = await undo(owner, solo);
	check(
		'undo of a first save removes that artifact',
		soloUndone.data?.undo?.outcome === 'undone' && (await artifactRow(soloId)) === null,
		soloUndone
	);
	const dropped = await makeCard(owner, { body: BODY, title: 'Never saved' });
	const discarded = await click(owner, dropped, { choice: 'cancel' });
	check(
		'Discard saves nothing',
		discarded.data?.resolution?.outcome === 'cancelled' &&
			(
				(await admin.from('onto_artifacts').select('id').eq('project_id', project.id))
					.data ?? []
			).length === 1,
		discarded
	);

	// ---- 7. A teammate who can only read the project ------------------------------------
	const matesCard = await makeCard(mate, { body: BODY, title: 'Reader page' });
	const refused = await click(mate, matesCard, { choice: 'apply' });
	check('a read-only teammate cannot save a page', refused.status === 403, refused);
	check(
		'and nothing was saved',
		((await admin.from('onto_artifacts').select('id').eq('project_id', project.id)).data ?? [])
			.length === 1
	);
	const mateRestore = await mate.call('POST', `/api/artifacts/${artifactId}/restore`, {
		version: 2
	});
	const mateDelete = await mate.call('DELETE', `/api/artifacts/${artifactId}`);
	check(
		'nor bring a version back or remove it',
		mateRestore.status === 403 &&
			mateDelete.status === 403 &&
			(await versionsOf(artifactId)).length === 4 &&
			(await artifactRow(artifactId)).deleted_at === null,
		{ restore: mateRestore.status, remove: mateDelete.status }
	);
	const mateContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
	await mateContext.addCookies(cookiesOf(mate));
	const matePage = await mateContext.newPage();
	await matePage.goto(`${base}/artifacts/${artifactId}`, {
		waitUntil: 'domcontentloaded',
		timeout: 90000
	});
	await matePage
		.locator('[data-testid="artifact-frame"][data-status="ready"]')
		.waitFor({ timeout: 30000 });
	check(
		'they can open the page, with no Remove button',
		(await matePage.locator('[data-testid="artifact-remove"]').count()) === 0
	);
	await mateContext.close();
	const elses = await click(mate, first, { choice: 'apply' });
	check("someone else's card cannot be clicked", elses.status === 404, elses);

	// ---- 8. Remove from the project, and put back ---------------------------------------
	await page2.close();
	// A fresh tab again: one tab navigating twice can crash on the dev build (AGENT_GOTCHAS).
	const removePage = await context.newPage();
	removePage.on('pageerror', (error) => consoleErrors.push(String(error.message).slice(0, 200)));
	await removePage.goto(`${base}/artifacts/${artifactId}`, {
		waitUntil: 'domcontentloaded',
		timeout: 90000
	});
	await removePage
		.locator('[data-testid="artifact-frame"][data-status="ready"]')
		.waitFor({ timeout: 30000 });
	await removePage.locator('[data-testid="artifact-remove"]').click();
	await removePage.getByRole('button', { name: 'Remove', exact: true }).click();
	await removePage.locator('[data-testid="artifact-removed"]').waitFor({ timeout: 20000 });
	check(
		'Remove takes it out of the project',
		Boolean((await artifactRow(artifactId)).deleted_at)
	);
	const gone = await owner.call('POST', `/api/artifacts/${artifactId}/restore`, { version: 2 });
	check('a removed page cannot be changed', gone.status === 404, gone);
	await removePage.getByRole('button', { name: 'Put it back' }).click();
	await removePage
		.locator('[data-testid="artifact-frame"][data-status="ready"]')
		.waitFor({ timeout: 30000 });
	check(
		'Put it back returns it with every version',
		(await artifactRow(artifactId)).deleted_at === null &&
			(await versionsOf(artifactId)).length === 4
	);

	check(
		'no errors were thrown in the browser',
		consoleErrors.length === 0,
		consoleErrors.slice(0, 3)
	);
	await context.close();
} finally {
	await browser.close();
	await dropQueuedJobs(admin, owner.userId, startedAt);
	await dropQueuedJobs(admin, mate.userId, startedAt);
	if (!keep) await sweep();
}

if (!keep) {
	const { count } = await admin
		.from('chat_sessions')
		.select('id', { count: 'exact', head: true })
		.in('user_id', [owner.userId, mate.userId])
		.like('title', `${PREFIX}%`);
	check('nothing of this run is left behind', count === 0, { chats: count });
}

console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
