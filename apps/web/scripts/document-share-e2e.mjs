// apps/web/scripts/document-share-e2e.mjs
//
// Two-account walk-through of sharing one document, against a running web server and the
// database it points at. Free: no model calls, and no email (the test accounts are listed as
// undeliverable, so the invite email is skipped; the email itself is covered by the unit test).
//
//   node apps/web/scripts/document-share-e2e.mjs --base http://localhost:5196
//
// The owner is the test account; the guest is the second test account, which exists only for
// two-person checks (docs/testing/TEST_ACCOUNTS.md). The owner gets a project with a document,
// a page inside it, and an unrelated document; the guest is NOT in the project. Then:
//   1. nothing is shared, and an outsider can't change that
//   2. invite the guest (view only): closed signed out, opens for them, the page inside opens
//      too, pictures point at the link, Shared with me, no comments or edits for a viewer
//   3. raise them to comment, then edit: they comment, save a change (with history), a stale
//      save is refused, the owner sees the comment in the app
//   4. turn "pages inside" off, and the page inside closes
//   5. remove them; they ask for access; the owner sees the request and lets them in
//   6. "Anyone with the link" view and comment; marks on the document list; Documents you've
//      shared; Stop sharing closes everything
//   7. an archived document's link is gone
// The guest never gets into the project itself. Cleans up.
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
const CHILD_LINE = 'Ask what success looks like in ninety days.';
const OUTSIDE_LINE = 'Pricing tiers are not for guests.';
const PICTURE_ID = '0b5e1a2c-3d4e-4f60-8a7b-9c0d1e2f3a4b';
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
const makeDocument = async (title, content) => {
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
	if (error) throw new Error(`document: ${error.message}`);
	return data;
};
const document = await makeDocument(
	'Onboarding playbook',
	`# Week one\n\n${BODY_LINE}\n\n![map](/api/onto/assets/${PICTURE_ID}/render?width=800)`
);
const child = await makeDocument('Kickoff call script', CHILD_LINE);
const outside = await makeDocument('Pricing', OUTSIDE_LINE);
await admin
	.from('onto_projects')
	.update({
		doc_structure: {
			version: 1,
			root: [
				{ id: document.id, order: 0, children: [{ id: child.id, order: 0 }] },
				{ id: outside.id, order: 1 }
			]
		}
	})
	.eq('id', project.id);
await dropQueuedJobs(admin, owner.userId, startedAt);

const shareApi = `/api/onto/documents/${document.id}/share`;
/** The reader page as HTML, the way a browser first receives it. */
const page = async (url, cookie) => {
	const response = await fetch(url, { headers: cookie ? { cookie } : {}, redirect: 'manual' });
	return { status: response.status, html: await response.text(), headers: response.headers };
};
const showsDocument = (html) => html.includes(BODY_LINE);
const showsText = (result, text) => result.status === 200 && result.html.includes(text);
const sharedWithGuest = async () =>
	((await guest.call('GET', '/api/onto/documents/shared-with-me')).data?.documents ?? []).filter(
		(row) => row.title === `${PREFIX}Onboarding playbook`
	);

try {
	// 1. Nothing shared yet.
	const start = await owner.call('GET', shareApi);
	check(
		'owner sees nothing shared and no link, and one page inside',
		start.status === 200 &&
			start.data?.can_manage === true &&
			start.data?.link_access === 'off' &&
			start.data?.url === null &&
			start.data?.people?.length === 0 &&
			start.data?.include_children === true &&
			start.data?.child_count === 1,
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
	const token = new URL(url).pathname.split('/').pop();
	check(
		'pictures in the document point at the link, not the app',
		asGuest.html.includes(`/d/${token}/asset/${PICTURE_ID}`) &&
			!asGuest.html.includes(`/api/onto/assets/${PICTURE_ID}`)
	);
	check(
		'a picture the document does not show is never served',
		(await page(`${readerUrl}/asset/11111111-1111-4111-8111-111111111111`, guest.cookie))
			.status === 404
	);
	check(
		'the page inside is listed and opens',
		asGuest.html.includes('Kickoff call script') &&
			showsText(await page(`${readerUrl}?page=${child.id}`, guest.cookie), CHILD_LINE)
	);
	check(
		'a document outside the shared one never opens through the link',
		(await page(`${readerUrl}?page=${outside.id}`, guest.cookie)).status === 404 &&
			!asGuest.html.includes('Pricing')
	);
	const tokenApi = `/api/share/documents/${token}`;
	check(
		'a viewer cannot read or add comments, or save changes',
		(await guest.call('GET', `${tokenApi}/comments`)).status === 403 &&
			(await guest.call('POST', `${tokenApi}/comments`, { body: 'hi' })).status === 403 &&
			(
				await guest.call('PATCH', tokenApi, {
					content: 'x',
					expected_updated_at: new Date().toISOString()
				})
			).status === 403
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

	// 3. Comment, then edit.
	const personId = afterOpen.data?.people?.[0]?.id;
	const raised = await owner.call('PATCH', `${shareApi}/people/${personId}`, {
		access: 'comment'
	});
	check('owner lets them comment', raised.data?.people?.[0]?.access === 'comment', raised);
	const commented = await guest.call('POST', `${tokenApi}/comments`, {
		body: 'Can we add the welcome video?'
	});
	check(
		'the guest leaves a comment',
		commented.status === 200 &&
			commented.data?.comments?.some(
				(c) => c.body === 'Can we add the welcome video?' && c.mine
			),
		commented
	);
	const inApp = await owner.call(
		'GET',
		`/api/onto/comments?project_id=${project.id}&entity_type=document&entity_id=${document.id}`
	);
	check(
		'the owner sees the guest’s comment in the app',
		(inApp.data?.comments ?? []).some(
				(c) => c.body === 'Can we add the welcome video?' && c.author?.name === guest.name
			),
		inApp
	);
	check(
		'a commenter still cannot save changes',
		(
			await guest.call('PATCH', tokenApi, {
				content: 'x',
				expected_updated_at: new Date().toISOString()
			})
		).status === 403
	);
	await owner.call('PATCH', `${shareApi}/people/${personId}`, { access: 'edit' });
	const before = await admin
		.from('onto_documents')
		.select('updated_at, content')
		.eq('id', document.id)
		.single();
	const saved = await guest.call('PATCH', tokenApi, {
		content: `${before.data.content}\n\nEdited by the guest.`.replace(
			`/api/onto/assets/${PICTURE_ID}/render`,
			`/d/${token}/asset/${PICTURE_ID}`
		),
		expected_updated_at: before.data.updated_at
	});
	const after = await admin
		.from('onto_documents')
		.select('content')
		.eq('id', document.id)
		.single();
	check(
		'an editor saves a change, and the document keeps the app’s picture address',
		saved.status === 200 &&
			after.data?.content?.includes('Edited by the guest.') &&
			after.data?.content?.includes(`/api/onto/assets/${PICTURE_ID}/render`) &&
			!after.data?.content?.includes(token),
		saved
	);
	const { data: versions } = await admin
		.from('onto_document_versions')
		.select('created_by')
		.eq('document_id', document.id);
	check(
		'the change is in the document’s history under the guest',
		(versions ?? []).some((v) => v.created_by === guest.actorId),
		versions
	);
	check(
		'a save over a newer change is refused',
		(
			await guest.call('PATCH', tokenApi, {
				content: 'stale',
				expected_updated_at: before.data.updated_at
			})
		).status === 409
	);

	// 4. Pages inside, off.
	const childrenOff = await owner.call('PATCH', shareApi, { include_children: false });
	check(
		'owner stops sharing the pages inside, and that page closes',
		childrenOff.data?.include_children === false &&
			(await page(`${readerUrl}?page=${child.id}`, guest.cookie)).status === 404,
		childrenOff.data
	);

	// 5. Remove the guest, who then asks to be let back in.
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
	const asked = await guest.call('POST', `${tokenApi}/request`);
	check('the guest asks for access', asked.data?.asked === true, asked);
	check(
		'the page now says they asked',
		(await page(readerUrl, guest.cookie)).html.includes('You asked the owner')
	);
	const withRequest = await owner.call('GET', shareApi);
	const request = withRequest.data?.requests?.[0];
	check('the owner sees the request', request?.email === guest.email, withRequest.data);
	const approved = await owner.call('POST', `${shareApi}/requests/${request?.id}`, {
		decision: 'view'
	});
	check(
		'the owner lets them in, and they can read it again',
		approved.status === 200 &&
			approved.data?.share?.requests?.length === 0 &&
			showsDocument((await page(readerUrl, guest.cookie)).html),
		approved
	);

	// 6. Anyone with the link.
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
			linkOn.html.includes('Anyone with the link · View only'),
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

	const commentLink = await owner.call('PATCH', shareApi, { link_access: 'comment' });
	check(
		'"can comment" link: signed-out readers are asked to sign in to comment',
		commentLink.data?.link_access === 'comment' &&
			(await page(readerUrl)).html.includes('to read and leave comments')
	);
	const marks = await owner.call('GET', `/api/onto/projects/${project.id}/document-shares`);
	check(
		'the document list marks the shared document only',
		marks.data?.marks?.[document.id]?.link_access === 'comment' &&
			marks.data?.marks?.[document.id]?.people_count === 1 &&
			!marks.data?.marks?.[outside.id],
		marks.data
	);
	check(
		'an outsider cannot read the marks',
		[403, 404].includes(
			(await guest.call('GET', `/api/onto/projects/${project.id}/document-shares`)).status
		)
	);
	const mine = await owner.call('GET', '/api/onto/documents/shared-by-me');
	check(
		'it is in the owner’s Documents you’ve shared',
		(mine.data?.documents ?? []).some((row) => row.document_id === document.id),
		mine
	);
	const stopped = await owner.call('POST', `${shareApi}/stop`);
	check(
		'Stop sharing turns the link off and takes everyone off',
		stopped.data?.link_access === 'off' &&
			stopped.data?.people?.length === 0 &&
			!showsDocument((await page(readerUrl)).html) &&
			!showsDocument((await page(readerUrl, guest.cookie)).html),
		stopped.data
	);
	check(
		'and it leaves Documents you’ve shared',
		!((await owner.call('GET', '/api/onto/documents/shared-by-me')).data?.documents ?? []).some(
			(row) => row.document_id === document.id
		)
	);

	// 7. An archived document stops being shared.
	await owner.call('PATCH', shareApi, { link_access: 'view' });
	await admin.from('onto_documents').update({ state_key: 'archived' }).eq('id', document.id);
	check('an archived document’s link is not found', (await page(readerUrl)).status === 404);
} finally {
	await cleanup();
	await dropQueuedJobs(admin, owner.userId, startedAt);
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
