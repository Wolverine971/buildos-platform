// apps/web/scripts/knowledge-explore-e2e.mjs
//
// The explorer page's answer (tasker 174, follow-on 2), through a running web server and the
// database it points at, as real signed-in accounts (so row security decides what each person
// may open). Free: no model or search calls.
//
//   node apps/web/scripts/knowledge-explore-e2e.mjs [--base http://localhost:5173] [--keep]
//
// Signs in as the test account, and as the second test account for the "nobody else sees it"
// checks (docs/testing/TEST_ACCOUNTS.md). Every name carries a random tag, and only rows with
// that tag are removed afterwards. Both accounts are left as they were found.
//
// How it reads the page: it asks for the page's data the way a browser does when you click a
// link to it (GET /knowledge/explore/__data.json?e=<id> with the session cookie) and decodes
// it with the library SvelteKit itself uses. That checks what the server sends, whatever the
// page does with it. The signed-out check opens the page itself and looks for the redirect.
//
// The fixture: Ann works at BRC (title Captain), BRC is filed under Corps, Ben is a second
// person; a throwaway project holds one task and one document, and each names Ann, Ben and
// BRC. The project, task and document are inserted with the service key (as
// knowledge-sharing-e2e.mjs and live-work-e2e.mjs do); everything else goes through the app.
//
// The walk: Ann in the middle (her organization with "inside Corps", Ben named with her twice,
// the project with its task and document) → BRC in the middle (what it sits inside, its
// person, the same work) → Corps in the middle (its part, and Ann through that part) → the
// project in the middle (who is named in it) → the task in the middle (who is named, its
// project, the document that shares its names) → no id opens on the account's own entry, with
// the people it knows, the organization named in its work and the project with the names →
// the other account gets "missing" for all of it → signed out is sent to sign in.

import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import {
	createAdmin,
	dropQueuedJobs,
	readWebEnv,
	signInTestAccount
} from './lib/test-accounts.mjs';

// devalue is SvelteKit's own dependency, not this package's: load the copy SvelteKit uses.
const here = createRequire(import.meta.url);
const kit = createRequire(here.resolve('@sveltejs/kit/package.json'));
const { unflatten } = await import(pathToFileURL(kit.resolve('devalue')).href);

const env = readWebEnv();
const args = process.argv.slice(2);
const base = args.includes('--base') ? args[args.indexOf('--base') + 1] : 'http://localhost:5173';
const keep = args.includes('--keep');
const admin = createAdmin(env);

let failures = 0;
function check(label, ok, detail) {
	console.log(
		`${ok ? '✓' : '✗'} ${label}${ok || detail === undefined ? '' : `: ${JSON.stringify(detail).slice(0, 700)}`}`
	);
	if (!ok) failures++;
}

const startedAt = new Date().toISOString();
const owner = await signInTestAccount({ which: 'main', base, env, admin });
const other = await signInTestAccount({ which: 'second', base, env, admin });

async function send(who, method, path, body) {
	const response = await fetch(`${base}${path}`, {
		method,
		headers: {
			...(who ? { cookie: who.cookie } : {}),
			origin: base,
			...(body === undefined ? {} : { 'content-type': 'application/json' })
		},
		body: body === undefined ? undefined : JSON.stringify(body)
	});
	const json = await response.json().catch(() => null);
	return { status: response.status, data: json?.data, error: json?.error ?? json?.message };
}

/**
 * What the explorer page's server sends for this address: { explore, missing, unavailable }.
 * A redirect comes back as { redirect }. Anything else comes back as { problem }.
 */
async function pageData(who, query = '') {
	const response = await fetch(
		`${base}/knowledge/explore/__data.json${query ? `?${query}` : ''}`,
		{ headers: who ? { cookie: who.cookie } : {}, redirect: 'manual' }
	);
	if (response.status >= 300 && response.status < 400)
		return { redirect: response.headers.get('location') ?? '' };
	const text = await response.text();
	let first;
	try {
		// Late parts of a page's data arrive as extra lines; the page's own data is in the first.
		first = JSON.parse(text.split('\n')[0]);
	} catch {
		return { problem: `status ${response.status}, not JSON: ${text.slice(0, 200)}` };
	}
	if (first?.type === 'redirect') return { redirect: first.location };
	// One part per layout, then the page: the page is the last one.
	const node = first?.nodes?.at(-1);
	if (first?.type !== 'data' || node?.type !== 'data')
		return { problem: `status ${response.status}: ${JSON.stringify(first).slice(0, 300)}` };
	return unflatten(node.data);
}

const group = (data, key) => data?.explore?.groups?.find((g) => g.key === key);
const item = (data, key, id) => group(data, key)?.items?.find((i) => i.id === id);
const idsOf = (data, key) => (group(data, key)?.items ?? []).map((i) => i.id);

// Letters only, so the tag reads as part of each name. The fixed word in front is this
// script's own, so a run that died can be swept without touching another script's rows.
const MARK = 'Explorefix';
const tag = `${MARK}${[...randomBytes(5)].map((b) => String.fromCharCode(97 + (b % 26))).join('')}`;
const N = {
	ann: `Ann Reyes${tag}`,
	ben: `Ben Stone${tag}`,
	corps: `${tag} Corps`,
	brc: `${tag} BRC`,
	project: `${tag} Field plan`,
	task: `${tag} Call the unit`,
	doc: `${tag} After action notes`
};

async function taggedEntries(word = tag) {
	const { data, error } = await admin
		.from('knowledge_entities')
		.select('id, kind, name')
		.in('owner_user_id', [owner.userId, other.userId])
		.ilike('name', `%${word}%`);
	if (error) throw new Error(error.message);
	return data;
}
async function taggedProjects(word = tag) {
	const { data, error } = await admin
		.from('onto_projects')
		.select('id, name')
		.eq('created_by', owner.actorId)
		.like('name', `${word}%`);
	if (error) throw new Error(error.message);
	return data;
}
/** Remove everything carrying the tag: name links, entries, then the project and what is in it. */
async function remove(word = tag) {
	const entries = await taggedEntries(word);
	if (entries.length) {
		const ids = entries.map((row) => row.id);
		const links = await admin.from('knowledge_record_links').delete().in('entity_id', ids);
		if (links.error) console.log(`cleanup of name links failed: ${links.error.message}`);
		const gone = await admin.from('knowledge_entities').delete().in('id', ids);
		if (gone.error) console.log(`cleanup of entries failed: ${gone.error.message}`);
	}
	for (const project of await taggedProjects(word)) {
		// Deleting the project takes its tasks, documents and membership with it.
		const gone = await admin.from('onto_projects').delete().eq('id', project.id);
		if (gone.error) console.log(`cleanup of ${project.name} failed: ${gone.error.message}`);
	}
}
// Leftovers from a run that died before its own cleanup.
await remove(MARK);

async function create(kind, name, extra = {}) {
	const made = await send(owner, 'POST', '/api/knowledge/entities', { kind, name, ...extra });
	if (made.status !== 200 || !made.data?.entity_id)
		throw new Error(`could not create ${name}: ${JSON.stringify(made)}`);
	return made.data.entity_id;
}
async function link(id, predicate, objectId, qualifiers) {
	const saved = await send(owner, 'POST', `/api/knowledge/entities/${id}/facts`, {
		facts: [{ predicate, object_id: objectId, ...(qualifiers ? { qualifiers } : {}) }]
	});
	if (saved.status !== 200) throw new Error(`could not link: ${JSON.stringify(saved)}`);
}
async function insert(table, row) {
	const { data, error } = await admin.from(table).insert(row).select('id').single();
	if (error) throw new Error(`${table}: ${error.message}`);
	return data.id;
}

try {
	// --- Fixture ------------------------------------------------------------------------------
	const ann = await create('person', N.ann, { know: true });
	const ben = await create('person', N.ben, { know: true });
	const corps = await create('org', N.corps);
	const brc = await create('org', N.brc);
	await link(brc, 'part_of', corps);
	await link(ann, 'works_at', brc, { title: 'Captain', current: true });

	const project = await insert('onto_projects', {
		name: N.project,
		type_key: 'project.base',
		created_by: owner.actorId
	});
	const member = await admin
		.from('onto_project_members')
		.upsert(
			[{ project_id: project, actor_id: owner.actorId, role_key: 'owner', access: 'admin' }],
			{ onConflict: 'project_id,actor_id' }
		);
	if (member.error) throw new Error(`project membership: ${member.error.message}`);
	const task = await insert('onto_tasks', {
		project_id: project,
		title: N.task,
		created_by: owner.actorId
	});
	const doc = await insert('onto_documents', {
		project_id: project,
		title: N.doc,
		type_key: 'document.default',
		created_by: owner.actorId
	});
	// A new task or document queues paid background reading; a fixture does not need it.
	await dropQueuedJobs(admin, owner.userId, startedAt);

	const names = await admin.from('knowledge_record_links').insert(
		[
			[task, 'task'],
			[doc, 'document']
		].flatMap(([recordId, recordKind]) =>
			[ann, ben, brc].map((entityId) => ({
				entity_id: entityId,
				owner_user_id: owner.userId,
				record_kind: recordKind,
				record_id: recordId,
				quote: 'named by the explorer check',
				created_via: 'manual'
			}))
		)
	);
	if (names.error) throw new Error(`name links: ${names.error.message}`);
	console.log(`fixture ready (${tag})`);

	// --- A person in the middle ---------------------------------------------------------------
	const annPage = await pageData(owner, `e=${ann}`);
	check(
		'a person opens in the middle, with nothing missing',
		annPage.missing === false &&
			annPage.unavailable === false &&
			annPage.explore?.center?.id === ann &&
			annPage.explore?.center?.kind === 'person' &&
			annPage.explore?.center?.kind_label === 'Person' &&
			annPage.explore?.center?.name === N.ann,
		annPage.explore?.center ?? annPage
	);
	check(
		'her organization says how, the title, and what it sits inside',
		item(annPage, 'orgs', brc)?.note === `Works at · Captain · inside ${N.corps}`,
		group(annPage, 'orgs')
	);
	const benWithAnn = item(annPage, 'with', ben);
	check(
		'the other person shows under people named with her, counted twice',
		benWithAnn?.count === 2 &&
			benWithAnn?.count_label === 'Named in 2 of the same tasks and documents',
		group(annPage, 'with')
	);
	check(
		'an organization already listed is not repeated under "in the same work"',
		!idsOf(annPage, 'orgwith').includes(brc),
		group(annPage, 'orgwith')
	);
	const annWork = group(annPage, `project:${project}`);
	check(
		'the project shows on the right with its task, then its document',
		annWork?.side === 'right' &&
			annWork?.label === N.project &&
			annWork?.head?.id === project &&
			annWork?.total === 2 &&
			JSON.stringify(annWork?.items?.map((i) => [i.kind, i.id])) ===
				JSON.stringify([
					['task', task],
					['document', doc]
				]),
		annWork ?? annPage.explore?.groups
	);
	check(
		'the summary counts one of each',
		annPage.explore?.totals?.org === 1 &&
			annPage.explore?.totals?.project === 1 &&
			annPage.explore?.totals?.task === 1 &&
			annPage.explore?.totals?.document === 1,
		annPage.explore?.totals
	);

	// --- An organization in the middle --------------------------------------------------------
	const brcPage = await pageData(owner, `e=${brc}`);
	check(
		'the organization says what it sits inside',
		brcPage.explore?.center?.kind_label === 'Organization' &&
			item(brcPage, 'up', corps)?.note === 'directly',
		group(brcPage, 'up') ?? brcPage
	);
	check(
		'its person shows with how and the title',
		item(brcPage, 'people', ann)?.note === 'Works at · Captain',
		group(brcPage, 'people')
	);
	check(
		'people named with it leave out the one already under People',
		item(brcPage, 'with', ben)?.count === 2 && !idsOf(brcPage, 'with').includes(ann),
		group(brcPage, 'with')
	);
	check(
		'the same work shows on the right',
		JSON.stringify(idsOf(brcPage, `project:${project}`)) === JSON.stringify([task, doc]),
		group(brcPage, `project:${project}`)
	);
	const corpsPage = await pageData(owner, `e=${corps}`);
	check(
		'the organization above shows its part, and the person through that part',
		item(corpsPage, 'down', brc)?.count === 2 &&
			item(corpsPage, 'people', ann)?.note === `Works at ${N.brc} · Captain`,
		corpsPage.explore?.groups ?? corpsPage
	);

	// --- A project in the middle --------------------------------------------------------------
	const projectPage = await pageData(owner, `project=${project}`);
	check(
		'the project shows the people and the organization named in it',
		projectPage.explore?.center?.kind === 'project' &&
			projectPage.explore?.center?.name === N.project &&
			item(projectPage, 'people', ann)?.count === 2 &&
			item(projectPage, 'people', ben)?.count === 2 &&
			item(projectPage, 'people', ann)?.count_label ===
				'Named in 2 tasks and documents here' &&
			item(projectPage, 'orgs', brc)?.count === 2,
		projectPage.explore?.groups ?? projectPage
	);
	check(
		'and the task and the document that name them, three names each',
		item(projectPage, 'tasks', task)?.count === 3 &&
			item(projectPage, 'documents', doc)?.count === 3,
		projectPage.explore?.groups
	);

	// --- A task in the middle -----------------------------------------------------------------
	const taskPage = await pageData(owner, `task=${task}`);
	check(
		'the task shows who is named, and its project',
		taskPage.explore?.center?.kind === 'task' &&
			taskPage.explore?.center?.href === `/projects/${project}/tasks/${task}` &&
			JSON.stringify(idsOf(taskPage, 'people').sort()) ===
				JSON.stringify([ann, ben].sort()) &&
			JSON.stringify(idsOf(taskPage, 'orgs')) === JSON.stringify([brc]) &&
			JSON.stringify(idsOf(taskPage, 'project')) === JSON.stringify([project]),
		taskPage.explore?.groups ?? taskPage
	);
	check(
		'and the document that shares its three names',
		item(taskPage, 'near', doc)?.count === 3 &&
			item(taskPage, 'near', doc)?.count_label === 'Shares 3 names with this one',
		group(taskPage, 'near')
	);
	const docPage = await pageData(owner, `doc=${doc}`);
	check(
		'the document opens in the middle too',
		docPage.explore?.center?.kind === 'document' &&
			docPage.explore?.center?.href === `/projects/${project}/documents/${doc}` &&
			item(docPage, 'near', task)?.count === 3,
		docPage.explore?.center ?? docPage
	);

	// --- No id: their own entry ---------------------------------------------------------------
	const ownPage = await pageData(owner);
	check(
		"with no id the middle is the account's own entry, with the people it knows",
		ownPage.missing === false &&
			ownPage.explore?.center?.is_self === true &&
			item(ownPage, 'know', ann)?.count === 2 &&
			item(ownPage, 'know', ben)?.count === 2,
		ownPage.explore ? (group(ownPage, 'know') ?? ownPage.explore.center) : ownPage
	);
	check(
		'and where names turn up most: the organization in the work, the project with the names',
		item(ownPage, 'orgwork', brc)?.count === 2 &&
			item(ownPage, 'projects', project)?.count === 2 &&
			item(ownPage, 'projects', project)?.count_label ===
				'2 tasks and documents here name someone',
		ownPage.explore?.groups?.map((g) => [g.key, g.total]) ?? ownPage
	);
	const badId = await pageData(owner, 'e=not-an-id');
	check(
		'an id that is not an id is "missing", not an error page',
		badId.missing === true && badId.explore === null && badId.unavailable === false,
		badId
	);

	// --- Nobody else --------------------------------------------------------------------------
	for (const [what, query] of [
		['the person', `e=${ann}`],
		['the organization', `e=${brc}`],
		['the project', `project=${project}`],
		['the task', `task=${task}`],
		['the document', `doc=${doc}`]
	]) {
		const theirs = await pageData(other, query);
		check(
			`another account gets "missing" for ${what}`,
			theirs.missing === true && theirs.explore === null,
			theirs
		);
	}
	const theirOwn = await pageData(other);
	check(
		"another account's own page shows none of it",
		theirOwn.missing === false && !JSON.stringify(theirOwn).includes(tag),
		theirOwn.problem ?? theirOwn.explore?.center
	);

	// --- Signed out ---------------------------------------------------------------------------
	const signedOut = await fetch(`${base}/knowledge/explore?e=${ann}`, { redirect: 'manual' });
	check(
		'signed out, the page sends you to sign in',
		signedOut.status >= 300 &&
			signedOut.status < 400 &&
			(signedOut.headers.get('location') ?? '').includes('/auth/login'),
		{ status: signedOut.status, location: signedOut.headers.get('location') }
	);
	const signedOutData = await pageData(null, `e=${ann}`);
	check(
		'and its data is not handed over either',
		String(signedOutData.redirect ?? '').includes('/auth/login') && !signedOutData.explore,
		signedOutData
	);
} finally {
	if (!keep) {
		await remove();
		await dropQueuedJobs(admin, owner.userId, startedAt);
		const left = (await taggedEntries()).length + (await taggedProjects()).length;
		console.log(left ? `cleanup left ${left} rows tagged ${tag}` : `cleaned up (${tag})`);
	} else {
		console.log(`kept rows tagged ${tag}`);
	}
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
