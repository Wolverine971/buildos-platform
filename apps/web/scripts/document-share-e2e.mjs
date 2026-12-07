// apps/web/scripts/document-share-e2e.mjs
//
// Two-account walk-through of sharing one document, against a running web server and the
// database it points at. Free: no model calls, and no email (the test accounts are listed as
// undeliverable, so the invite email is skipped; the email itself is covered by the unit test).
//
//   node apps/web/scripts/document-share-e2e.mjs --base http://localhost:5196
//
// The owner is the test account; the guest is the second test account, which exists only for
// two-person checks (docs/testing/TEST_ACCOUNTS.md). The owner gets a project with one
// document, and the guest is NOT in the project. Then: nothing is shared → the owner invites
// the guest's address → the reader page stays closed signed out and opens for the guest → it
// shows under the guest's "Shared with me" → the owner removes them and it closes → the owner
// turns on "Anyone with the link" and it opens signed out → off again and it closes. The guest
// never gets into the project itself. Cleans up.
import {
	createAdmin,
	dropQueuedJobs,
	readWebEnv,
	signInTestAccount
} from './lib/test-accounts.mjs';

const env = readWebEnv();
const args = process.argv.slice(2);
const base = args.includes('--base') ? args[args.indexOf('--base') + 1] : 'http://localhost:5196';
const admin = createAdmin(env);
const PREFIX = 'DSH · ';
const BODY_LINE = 'Kickoff call on day one, then the welcome note.';
const startedAt = new Date().toISOString();

let failures = 0;
const check = (label, ok, detail) => {
	if (!ok) failures += 1;
	console.log(
		`${ok ? 'PASS' : 'FAIL'} ${label}${ok || detail === undefined ? '' : ` (${JSON.stringify(detail).slice(0, 300)})`}`
	);
};

const owner = await signInTestAccount({ which: 'main', base, env, admin });
const guest = await signInTestAccount({ which: 'second', base, env, admin });

async function cleanup() {
	const { data } = await admin
		.from('onto_projects')
		.select('id')
		.like('name', `${PREFIX}%`)
		.eq('created_by', owner.actorId);
	const ids = (data ?? []).map((row) => row.id);
	if (!ids.length) return;
	// Shares and invited people go with their document.
	await admin.from('onto_documents').delete().in('project_id', ids);
	await admin.from('onto_projects').delete().in('id', ids);
}
await cleanup();

const { data: project, error: projectError } = await admin
	.from('onto_projects')
	.insert({ name: `${PREFIX}Share check`, type_key: 'project.base', created_by: owner.actorId })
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
		title: `${PREFIX}Onboarding playbook`,
		type_key: 'document.default',
		content: `# Week one\n\n${BODY_LINE}`
	})
	.select('id')
	.single();
if (documentError) throw new Error(`document: ${documentError.message}`);
await dropQueuedJobs(admin, owner.userId, startedAt);

const shareApi = `/api/onto/documents/${document.id}/share`;
/** The reader page as HTML, the way a browser first receives it. */
const page = async (url, cookie) => {
	const response = await fetch(url, { headers: cookie ? { cookie } : {}, redirect: 'manual' });
	return { status: response.status, html: await response.text(), headers: response.headers };
};
const showsDocument = (html) => html.includes(BODY_LINE);
const sharedWithGuest = async () =>
	((await guest.call('GET', '/api/onto/documents/shared-with-me')).data?.documents ?? []).filter(
		(row) => row.title === `${PREFIX}Onboarding playbook`
	);

try {
	// 1. Nothing shared yet.
	const start = await owner.call('GET', shareApi);
	check(
		'owner sees nothing shared and no link',
		start.status === 200 &&
			start.data?.can_manage === true &&
			start.data?.link_access === 'off' &&
			start.data?.url === null &&
			start.data?.people?.length === 0,
		start
	);
	check(
		'someone outside the project cannot see sharing',
		(await guest.call('GET', shareApi)).status === 404
	);
	check(
		'someone outside the project cannot turn the link on',
		(await guest.call('PATCH', shareApi, { link_access: 'view' })).status === 404
	);
	check(
		'a made-up link is not found',
		(await page(`${base}/d/${'A'.repeat(32)}`)).status === 404
	);
	check(
		'the owner cannot invite themselves',
		(await owner.call('POST', `${shareApi}/people`, { email: owner.email })).status === 400
	);

	// 2. Invite the guest's address.
	const invited = await owner.call('POST', `${shareApi}/people`, { email: guest.email });
	const url = invited.data?.share?.url;
	check(
		'owner invites a person; they are listed and a link exists',
		invited.status === 200 &&
			invited.data?.share?.people?.[0]?.email === guest.email &&
			typeof url === 'string' &&
			/\/d\/[A-Za-z0-9_-]{32}$/.test(url),
		invited
	);
	check(
		'no email goes to a test address',
		invited.data?.email_sent === false && invited.data?.email_skipped === 'undeliverable',
		invited.data
	);
	check(
		'inviting the same address twice is refused',
		(await owner.call('POST', `${shareApi}/people`, { email: guest.email })).status === 409
	);
	const readerUrl = `${base}${new URL(url).pathname}`;

	const signedOut = await page(readerUrl);
	check(
		'signed out: the page asks to sign in and shows nothing of the document',
		signedOut.status === 200 &&
			signedOut.html.includes('This document is private') &&
			!showsDocument(signedOut.html) &&
			!signedOut.html.includes('Onboarding playbook'),
		signedOut.status
	);
	check(
		'the page tells search engines to stay away',
		(signedOut.headers.get('x-robots-tag') ?? '').includes('noindex'),
		signedOut.headers.get('x-robots-tag')
	);

	const asGuest = await page(readerUrl, guest.cookie);
	check(
		'the invited person opens it and reads the document',
		asGuest.status === 200 &&
			showsDocument(asGuest.html) &&
			asGuest.html.includes('Onboarding playbook'),
		asGuest.status
	);
	check(
		'the invited person still cannot open the document inside the project',
		[403, 404].includes((await guest.call('GET', `/api/onto/documents/${document.id}`)).status)
	);
	check('it shows under the guest’s Shared with me', (await sharedWithGuest()).length === 1);
	const afterOpen = await owner.call('GET', shareApi);
	check(
		'the owner sees that they opened it',
		Boolean(afterOpen.data?.people?.[0]?.last_opened_at),
		afterOpen.data?.people
	);

	const asOwner = await page(readerUrl, owner.cookie);
	check(
		'the owner opening the link gets a way back into the app',
		showsDocument(asOwner.html) && asOwner.html.includes('Open in BuildOS'),
		asOwner.status
	);

	// 3. Remove the guest.
	const personId = afterOpen.data?.people?.[0]?.id;
	const removed = await owner.call('DELETE', `${shareApi}/people/${personId}`);
	check(
		'owner removes the person',
		removed.status === 200 && removed.data?.people?.length === 0,
		removed
	);
	const afterRemove = await page(readerUrl, guest.cookie);
	check(
		'the removed person can no longer read it',
		afterRemove.html.includes('This document is private') && !showsDocument(afterRemove.html),
		afterRemove.status
	);
	check('and it leaves their Shared with me', (await sharedWithGuest()).length === 0);

	// 4. Anyone with the link.
	const on = await owner.call('PATCH', shareApi, { link_access: 'view' });
	check(
		'owner turns the link on; the address stays the same',
		on.data?.link_access === 'view' && on.data?.url === url,
		on
	);
	const linkOn = await page(readerUrl);
	check(
		'signed out: anyone with the link reads the document',
		linkOn.status === 200 &&
			showsDocument(linkOn.html) &&
			linkOn.html.includes('Anyone with the link can view'),
		linkOn.status
	);
	const off = await owner.call('PATCH', shareApi, { link_access: 'off' });
	const linkOff = await page(readerUrl);
	check(
		'owner turns the link off and it closes again',
		off.data?.link_access === 'off' &&
			linkOff.html.includes('This document is private') &&
			!showsDocument(linkOff.html),
		linkOff.status
	);

	// 5. An archived document stops being shared.
	await owner.call('PATCH', shareApi, { link_access: 'view' });
	await admin.from('onto_documents').update({ state_key: 'archived' }).eq('id', document.id);
	check('an archived document’s link is not found', (await page(readerUrl)).status === 404);
} finally {
	await cleanup();
	await dropQueuedJobs(admin, owner.userId, startedAt);
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
