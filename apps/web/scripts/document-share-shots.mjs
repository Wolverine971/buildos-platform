// apps/web/scripts/document-share-shots.mjs
//
// Screenshots of document sharing, against a running web server and the database it points
// at: the Share window (levels, link, pages inside, a request to answer), the reader page
// (pages inside, comments, Edit, sign in to comment, ask for access, private), the mark on
// the document list, "Documents you've shared", and "Shared with me". Free: no model
// calls (the home screen's daily-brief request is blocked), and no email (test addresses are
// listed as undeliverable).
//
//   node apps/web/scripts/document-share-shots.mjs --base http://localhost:5196 --out /abs/dir
//
// The owner is the test account and the guest is the second test account
// (docs/testing/TEST_ACCOUNTS.md). Cleans up.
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
const out = arg('--out', '/tmp/document-share-shots');
mkdirSync(out, { recursive: true });
const admin = createAdmin(env);
const PREFIX = 'DSH · ';
const TITLE = `${PREFIX}Onboarding playbook`;
const startedAt = new Date().toISOString();
const owner = await signInTestAccount({ which: 'main', base, env, admin });
const guest = await signInTestAccount({ which: 'second', base, env, admin });

async function cleanup() {
	const { data } = await admin
		.from('onto_projects')
		.select('id')
		.like('name', `${PREFIX}%`)
		.in('created_by', [owner.actorId, guest.actorId]);
	const ids = (data ?? []).map((row) => row.id);
	if (!ids.length) return;
	await admin.from('onto_documents').delete().in('project_id', ids);
	await admin.from('onto_projects').delete().in('id', ids);
}
await cleanup();

const { data: project, error: projectError } = await admin
	.from('onto_projects')
	.insert({ name: `${PREFIX}Client launch`, type_key: 'project.base', created_by: owner.actorId })
	.select('id')
	.single();
if (projectError) throw new Error(`project: ${projectError.message}`);
await admin
	.from('onto_project_members')
	.upsert(
		{ project_id: project.id, actor_id: owner.actorId, role_key: 'owner', access: 'admin' },
		{ onConflict: 'project_id,actor_id' }
	);
const { data: document, error: documentError } = await admin
	.from('onto_documents')
	.insert({
		project_id: project.id,
		created_by: owner.actorId,
		title: TITLE,
		type_key: 'document.default',
		content: [
			'The steps we run for every new client in their first two weeks, and who owns each one.',
			'## Week one',
			'- Kickoff call\n- Shared folder\n- Access to the tools they need',
			'Send the welcome note the same day the contract is signed.',
			'## Week two',
			'First deliverable review, then a short check-in on what is confusing so far.'
		].join('\n\n')
	})
	.select('id')
	.single();
if (documentError) throw new Error(`document: ${documentError.message}`);
const pageInside = async (title, content) => {
	const { data, error } = await admin
		.from('onto_documents')
		.insert({
			project_id: project.id,
			created_by: owner.actorId,
			title: `${PREFIX}${title}`,
			type_key: 'document.default',
			content
		})
		.select('id')
		.single();
	if (error) throw new Error(`page: ${error.message}`);
	return data.id;
};
const kickoff = await pageInside(
	'Kickoff call script',
	'Ask what success looks like in ninety days.'
);
const welcome = await pageInside('Welcome note template', 'Hi {name}, glad to have you with us.');
const pricing = await pageInside('Pricing notes', 'Internal only.');
await admin
	.from('onto_projects')
	.update({
		doc_structure: {
			version: 1,
			root: [
				{
					id: document.id,
					order: 0,
					children: [
						{ id: kickoff, order: 0 },
						{ id: welcome, order: 1 }
					]
				},
				{ id: pricing, order: 1 }
			]
		}
	})
	.eq('id', project.id);
await dropQueuedJobs(admin, owner.userId, startedAt);

const shareApi = `/api/onto/documents/${document.id}/share`;
const invited = await owner.call('POST', `${shareApi}/people`, {
	email: guest.email,
	access: 'comment'
});
if (invited.status !== 200) throw new Error(`invite: ${invited.status} ${invited.error}`);
await owner.call('PATCH', shareApi, { link_access: 'comment' });
const readerUrl = `${base}${new URL(invited.data.share.url).pathname}`;
const token = new URL(invited.data.share.url).pathname.split('/').pop();
const personId = invited.data.share.people[0].id;
await guest.call('POST', `/api/share/documents/${token}/comments`, {
	body: 'Can we send the welcome note before the kickoff call instead of after?'
});
await owner.call('POST', '/api/onto/comments', {
	project_id: project.id,
	entity_type: 'document',
	entity_id: document.id,
	body: 'Good call. I moved it up.'
});
await guest.call('POST', `/api/share/documents/${token}/comments`, {
	body: 'Week two could use a short survey too.'
});

// The other way round, for the home screen: the second account owns a document and shares it
// with the test account, whose home screen then shows "Shared with me". (The second account
// has never finished setup, so its own home screen is the setup screen.)
const { data: theirProject, error: theirProjectError } = await admin
	.from('onto_projects')
	.insert({ name: `${PREFIX}Their project`, type_key: 'project.base', created_by: guest.actorId })
	.select('id')
	.single();
if (theirProjectError) throw new Error(`their project: ${theirProjectError.message}`);
await admin.from('onto_project_members').upsert(
	{
		project_id: theirProject.id,
		actor_id: guest.actorId,
		role_key: 'owner',
		access: 'admin'
	},
	{ onConflict: 'project_id,actor_id' }
);
const { data: theirDocument, error: theirDocumentError } = await admin
	.from('onto_documents')
	.insert({
		project_id: theirProject.id,
		created_by: guest.actorId,
		title: `${PREFIX}Venue shortlist`,
		type_key: 'document.default',
		content: 'Three venues worth a visit before we book.'
	})
	.select('id')
	.single();
if (theirDocumentError) throw new Error(`their document: ${theirDocumentError.message}`);
await dropQueuedJobs(admin, guest.userId, startedAt);
const sharedBack = await guest.call(
	'POST',
	`/api/onto/documents/${theirDocument.id}/share/people`,
	{
		email: owner.email
	}
);
if (sharedBack.status !== 200)
	throw new Error(`share back: ${sharedBack.status} ${sharedBack.error}`);

const { chromium, devices } = await import('@playwright/test');
const browser = await chromium.launch({ args: ['--js-flags=--max-old-space-size=4096'] });
const cookiesOf = (who) =>
	who.cookie.split('; ').map((pair) => {
		const i = pair.indexOf('=');
		return { name: pair.slice(0, i), value: pair.slice(i + 1), url: base };
	});
const DESKTOP = { viewport: { width: 1280, height: 820 } };
const PHONE = { ...devices['iPhone 14'] };

let n = 0;
/** One fresh tab per picture (the dev build is heavy; a tab that navigates twice can crash). */
async function picture(name, { who = null, device = DESKTOP, path, steps, full = false }) {
	const context = await browser.newContext(device);
	if (who) await context.addCookies(cookiesOf(who));
	// Opening home would start today's daily brief, a paid model call. Never let it through.
	await context.route('**/api/daily-briefs/ensure-today', (route) => route.abort());
	const page = await context.newPage();
	page.on('load', () => {
		page.getByRole('button', { name: 'Necessary only' })
			.click({ timeout: 20000 })
			.catch(() => {});
		page.getByRole('button', { name: "I'll do this later" })
			.click({ timeout: 20000 })
			.catch(() => {});
	});
	n += 1;
	const file = `${out}/${String(n).padStart(2, '0')}-${name}.png`;
	try {
		await page.goto(path.startsWith('http') ? path : `${base}${path}`, {
			waitUntil: 'domcontentloaded',
			timeout: 90000
		});
		await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
		const note = await steps?.(page);
		await page.waitForTimeout(900);
		await page.screenshot({ path: file, fullPage: full });
		console.log(`saved ${file}${note ? `  (${note})` : ''}`);
	} catch (error) {
		await page.screenshot({ path: file }).catch(() => {});
		console.log(
			`STOPPED at ${name}: ${error.message.split('\n')[0]}  (saved what was on screen)`
		);
	} finally {
		await context.close();
	}
}

async function openShareWindow(page) {
	await page
		.getByRole('heading', { name: /Onboarding playbook/ })
		.first()
		.waitFor({ timeout: 90000 });
	await page.waitForTimeout(1500);
	await page.getByRole('button', { name: 'Share this doc' }).first().click();
	await page.getByRole('dialog').getByText('Who can open this').waitFor({ timeout: 30000 });
}

try {
	const docPath = `/projects?open=document:${document.id}`;
	await picture('share-window-desktop', { who: owner, path: docPath, steps: openShareWindow });
	await picture('share-window-phone', {
		who: owner,
		device: PHONE,
		path: docPath,
		steps: async (page) => {
			await openShareWindow(page);
			await page
				.getByRole('dialog')
				.getByText('Anyone with the link')
				.scrollIntoViewIfNeeded();
		}
	});
	await picture('reader-commenter-desktop', {
		who: guest,
		path: readerUrl,
		full: true,
		steps: async (page) => {
			await page.getByText('Good call. I moved it up.').waitFor({ timeout: 30000 });
			return 'pages inside listed, comments loaded';
		}
	});
	await picture('reader-page-inside', { who: guest, path: `${readerUrl}?page=${kickoff}` });
	await picture('reader-link-signed-out-phone', { device: PHONE, path: readerUrl, full: true });
	await owner.call('PATCH', `${shareApi}/people/${personId}`, { access: 'edit' });
	await picture('reader-editor-editing', {
		who: guest,
		path: readerUrl,
		steps: async (page) => {
			await page.getByRole('button', { name: 'Edit' }).click({ timeout: 30000 });
			await page.getByLabel('Document text (Markdown)').waitFor({ timeout: 15000 });
			return 'Edit opens the text';
		}
	});
	await picture('document-list-marks', {
		who: owner,
		path: `/projects/${project.id}`,
		steps: async (page) => {
			await page
				.getByRole('tab', { name: /Knowledge base/ })
				.first()
				.click({ timeout: 90000 });
			await page
				.getByLabel(/^Shared:/)
				.first()
				.waitFor({ timeout: 30000 });
			return 'shared mark on the document row';
		}
	});
	await picture('people-tab-documents-youve-shared', {
		who: owner,
		path: '/profile?tab=people',
		steps: async (page) => {
			const heading = page.getByRole('heading', { name: "Documents you've shared" });
			await heading.waitFor({ timeout: 60000 });
			await heading.scrollIntoViewIfNeeded();
			return 'listed with Stop';
		}
	});
	await picture('home-shared-with-me', {
		who: owner,
		path: '/',
		steps: async (page) => {
			// The sidebar starts folded to an icon strip; the people icon opens the section.
			await page
				.getByRole('button', { name: /^Shared with me/ })
				.first()
				.click({ timeout: 30000 });
			await page.getByRole('link', { name: /Venue shortlist/ }).waitFor({ timeout: 15000 });
			return 'the shared document is listed in the sidebar';
		}
	});
	// Removed, they ask to be let back in; the owner sees it in the Share window.
	await owner.call('DELETE', `${shareApi}/people/${personId}`);
	await owner.call('PATCH', shareApi, { link_access: 'off' });
	await picture('reader-ask-for-access', { who: guest, path: readerUrl });
	await guest.call('POST', `/api/share/documents/${token}/request`);
	await picture('reader-asked', { who: guest, path: readerUrl });
	await picture('share-window-request', { who: owner, path: docPath, steps: openShareWindow });
	await owner.call('POST', `${shareApi}/stop`);
	await picture('reader-private-signed-out', { path: readerUrl });
} finally {
	await browser.close();
	await cleanup();
	await dropQueuedJobs(admin, owner.userId, startedAt);
	await dropQueuedJobs(admin, guest.userId, startedAt);
}
