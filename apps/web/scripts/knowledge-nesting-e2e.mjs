// apps/web/scripts/knowledge-nesting-e2e.mjs
//
// Organizations filed under organizations (tasker 174), through a running web server and the
// database it points at, as real signed-in accounts (so row security and the database's own
// loop guard are exercised). Free: no model or search calls.
//
//   node apps/web/scripts/knowledge-nesting-e2e.mjs [--base http://localhost:5173] [--keep]
//
// Signs in as the test account, and as the second test account for the "nobody else sees it"
// checks (docs/testing/TEST_ACCOUNTS.md). Every name carries a random tag, and only rows with
// that tag are removed afterwards.
//
// The walk: Corps > Recon > BRC plus a second parent (Reserve) for a unit → a loop is refused
// in plain words → the entry's tree answer has the paths up and everyone tied to it or to
// anything under it, each with the reason → the people filters agree with it ("connected to"
// by name, by "also known as", and "who works at" looking inside what is filed beneath) → a
// saved contact carrying the name is offered, not linked → merging across a chain is refused
// and nothing changes → a parent and its direct child still merge → the other account sees
// none of it.

import { randomBytes } from 'node:crypto';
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

const admin = createAdmin(env);

let failures = 0;
function check(label, ok, detail) {
	console.log(
		`${ok ? '✓' : '✗'} ${label}${ok || detail === undefined ? '' : `: ${JSON.stringify(detail).slice(0, 600)}`}`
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
			cookie: who.cookie,
			origin: base,
			...(body === undefined ? {} : { 'content-type': 'application/json' })
		},
		body: body === undefined ? undefined : JSON.stringify(body)
	});
	const json = await response.json().catch(() => null);
	return { status: response.status, data: json?.data, error: json?.error ?? json?.message };
}

// Letters only, so the tag reads as part of each name. The fixed word in front is this
// script's own, so a run that died can be swept without touching another script's rows.
const MARK = 'Nestfix';
const tag = `${MARK}${[...randomBytes(5)].map((b) => String.fromCharCode(97 + (b % 26))).join('')}`;
const N = {
	corps: `${tag} Corps`,
	nickname: `${tag}MC`,
	recon: `${tag} Recon`,
	brc: `${tag} BRC`,
	reserve: `${tag} Reserve`,
	unit: `${tag} Fourth Company`,
	ann: `Ann Reyes${tag}`,
	ben: `Ben Stone${tag}`,
	cy: `Cy Ford${tag}`,
	gus: `Gus Hale${tag}`,
	tagged: `${tag} Recon Malone`
};

async function tagged(word = tag) {
	const { data, error } = await admin
		.from('knowledge_entities')
		.select('id, kind, name, status')
		.in('owner_user_id', [owner.userId, other.userId])
		.ilike('name', `%${word}%`);
	if (error) throw new Error(error.message);
	return data;
}
async function remove(rows) {
	if (!rows.length) return;
	const ids = rows.map((row) => row.id);
	// A merge leaves a history row that outlives its entries; the test account stays empty.
	const history = await admin.from('knowledge_merge_history').delete().in('kept_id', ids);
	if (history.error) console.log(`cleanup of merge history failed: ${history.error.message}`);
	const { error } = await admin.from('knowledge_entities').delete().in('id', ids);
	if (error) console.log(`cleanup failed: ${error.message}`);
}
// Leftovers from a run that died before its own cleanup.
await remove(await tagged(MARK));

async function create(kind, name, extra = {}) {
	const made = await send(owner, 'POST', '/api/knowledge/entities', { kind, name, ...extra });
	if (made.status !== 200 || !made.data?.entity_id)
		throw new Error(`could not create ${name}: ${JSON.stringify(made)}`);
	return made.data.entity_id;
}
const link = (who, id, predicate, objectId, qualifiers) =>
	send(who, 'POST', `/api/knowledge/entities/${id}/facts`, {
		facts: [{ predicate, object_id: objectId, ...(qualifiers ? { qualifiers } : {}) }]
	});
const tree = (who, id) => send(who, 'GET', `/api/knowledge/entities/${id}/tree`);
const people = (who, filters) =>
	send(who, 'POST', '/api/knowledge/connections', { filters, limit: 50 });
const names = (rows) => (rows ?? []).map((row) => row.name).sort();

try {
	const corps = await create('org', N.corps);
	const recon = await create('org', N.recon);
	const brc = await create('org', N.brc);
	const reserve = await create('org', N.reserve);
	const unit = await create('org', N.unit);
	const ann = await create('person', N.ann, { know: true });
	const ben = await create('person', N.ben, { know: true });
	const cy = await create('person', N.cy);
	const gus = await create('person', N.gus, { know: true });
	await dropQueuedJobs(admin, owner.userId, startedAt);

	// --- Filing -------------------------------------------------------------------------------
	const filed = await link(owner, recon, 'part_of', corps);
	check(
		'filing Recon under Corps saves one link and returns its id',
		filed.status === 200 &&
			filed.data?.facts?.added === 1 &&
			filed.data?.links?.[0]?.object_id === corps &&
			Boolean(filed.data?.links?.[0]?.fact_id),
		filed
	);
	for (const [child, parent] of [
		[brc, recon],
		[reserve, corps],
		[unit, recon],
		[unit, reserve]
	]) {
		const saved = await link(owner, child, 'part_of', parent);
		if (saved.status !== 200) check('filing the rest of the tree', false, saved);
	}
	const again = await link(owner, brc, 'part_of', recon);
	check(
		'filing the same thing twice adds nothing',
		again.status === 200 && again.data?.facts?.added === 0 && again.data?.facts?.existing === 1,
		again
	);

	const loop = await link(owner, corps, 'part_of', brc);
	check(
		'a loop is refused in plain words (Corps under BRC)',
		loop.status === 400 &&
			String(loop.error).includes('already sits under') &&
			String(loop.error).includes(N.corps),
		loop
	);
	const direct = await link(owner, recon, 'part_of', brc);
	check('a two-entry loop is refused too', direct.status === 400, direct);

	// --- People -------------------------------------------------------------------------------
	const ties = [
		await link(owner, ann, 'works_at', corps, { title: 'Captain', current: true }),
		await link(owner, ben, 'member_of', brc, { role: 'Student', start: '2014' }),
		await link(owner, cy, 'educated_at', recon),
		await link(owner, gus, 'works_at', unit, { end: '2019' })
	];
	check(
		'works at, was part of and studied at all save',
		ties.every((answer) => answer.status === 200 && answer.data?.facts?.added === 1),
		ties.map((answer) => answer.error ?? answer.data?.problems)
	);
	const wrongKind = await link(owner, recon, 'member_of', corps);
	check(
		'"was part of" is for people: an organization is refused',
		wrongKind.status === 400,
		wrongKind
	);
	await send(owner, 'POST', `/api/knowledge/entities/${corps}/facts`, {
		facts: [{ predicate: 'alias', value: N.nickname }]
	});
	const contact = await admin
		.from('knowledge_entities')
		.insert({
			kind: 'person',
			name: N.tagged,
			scope: 'private',
			owner_user_id: owner.userId,
			created_via: 'import'
		})
		.select('id')
		.single();
	if (contact.error) throw new Error(contact.error.message);

	// --- The card's answer --------------------------------------------------------------------
	const corpsTree = await tree(owner, corps);
	check(
		'the top of the tree counts everyone under it',
		corpsTree.status === 200 &&
			!corpsTree.data?.unavailable &&
			corpsTree.data?.people_total === 4 &&
			JSON.stringify(names(corpsTree.data?.people)) ===
				JSON.stringify([N.ann, N.ben, N.cy, N.gus].sort()) &&
			corpsTree.data?.orgs?.length === 5 &&
			corpsTree.data?.paths?.length === 0,
		corpsTree.data ?? corpsTree
	);
	const first = corpsTree.data?.people?.[0];
	check(
		'someone tied straight to the entry comes first, with the reason',
		first?.name === N.ann &&
			first?.direct === true &&
			first?.ties?.[0]?.how === 'works_at' &&
			first?.ties?.[0]?.title === 'Captain',
		first
	);
	const benRow = corpsTree.data?.people?.find((person) => person.name === N.ben);
	check(
		'someone under it says which organization and how',
		benRow?.direct === false &&
			benRow?.ties?.[0]?.how === 'member_of' &&
			benRow?.ties?.[0]?.org === N.brc &&
			benRow?.ties?.[0]?.title === 'Student',
		benRow
	);
	const gusRow = corpsTree.data?.people?.find((person) => person.name === N.gus);
	check('a job with an end date reads as past', gusRow?.ties?.[0]?.current === false, gusRow);

	const reconTree = await tree(owner, recon);
	check(
		'the middle of the tree counts only its own branch',
		JSON.stringify(names(reconTree.data?.people)) ===
			JSON.stringify([N.ben, N.cy, N.gus].sort()) &&
			JSON.stringify(reconTree.data?.paths?.map((path) => path.map((org) => org.name))) ===
				JSON.stringify([[N.corps]]),
		reconTree.data
	);
	check(
		'a saved contact carrying the name is offered, and is not linked',
		reconTree.data?.suggestions?.some((person) => person.name === N.tagged) &&
			!reconTree.data?.people?.some((person) => person.name === N.tagged),
		reconTree.data?.suggestions
	);
	const unitTree = await tree(owner, unit);
	check(
		'an entry with two parents has two ways up',
		JSON.stringify(
			(unitTree.data?.paths ?? [])
				.map((path) => path.map((org) => org.name).join(' > '))
				.sort()
		) === JSON.stringify([`${N.corps} > ${N.recon}`, `${N.corps} > ${N.reserve}`].sort()),
		unitTree.data?.paths
	);
	const benTree = await tree(owner, ben);
	check(
		"a person's answer is the organizations they are tied to and what those sit inside",
		benTree.data?.ties?.[0]?.org === N.brc &&
			JSON.stringify(names(benTree.data?.orgs)) ===
				JSON.stringify([N.brc, N.corps, N.recon].sort()),
		benTree.data
	);

	// --- The people filters agree with the card ----------------------------------------------
	const connected = await people(owner, { connected_to: [N.corps] });
	check(
		'"connected to" by name lists the same people as the card',
		connected.status === 200 &&
			connected.data?.total === 4 &&
			JSON.stringify(names(connected.data?.people)) ===
				JSON.stringify(names(corpsTree.data?.people)),
		connected.data ?? connected
	);
	check(
		'each of them says how they are connected',
		connected.data?.people?.every((person) => person.connected?.length > 0),
		connected.data?.people?.map((person) => person.connected)
	);
	const byNickname = await people(owner, { connected_to: [N.nickname] });
	check(
		'"connected to" also answers to another spelling of the name',
		byNickname.data?.total === 4,
		byNickname.data ?? byNickname
	);
	const byId = await people(owner, { connected_to_ids: [recon] });
	check(
		'"connected to" by id matches the middle card',
		JSON.stringify(names(byId.data?.people)) === JSON.stringify(names(reconTree.data?.people)),
		byId.data ?? byId
	);
	const worksNow = await people(owner, { company_ids: [corps], scope: 'all' });
	check(
		'"who works at" still means a current job at it or under it',
		JSON.stringify(names(worksNow.data?.people)) === JSON.stringify([N.ann]),
		worksNow.data ?? worksNow
	);
	const worksEver = await people(owner, {
		company_ids: [corps],
		employment: 'any',
		scope: 'all'
	});
	check(
		'"who has worked at" looks inside everything filed under it',
		JSON.stringify(names(worksEver.data?.people)) === JSON.stringify([N.ann, N.gus].sort()),
		worksEver.data ?? worksEver
	);
	const nobody = await people(owner, { connected_to: [`${tag} Nowhere`] });
	check(
		'"connected to" something unknown is nobody, not everybody',
		nobody.status === 200 && nobody.data?.total === 0 && nobody.data?.people?.length === 0,
		nobody.data ?? nobody
	);

	// --- Merging ------------------------------------------------------------------------------
	const across = await send(owner, 'POST', '/api/knowledge/merge', { keep: corps, merge: brc });
	const afterRefusal = await tagged();
	check(
		'merging across a chain is refused with a way forward, and nothing changes',
		across.status === 400 &&
			String(across.error).includes('File one under the other') &&
			afterRefusal.filter((row) => [corps, brc].includes(row.id) && row.status === 'active')
				.length === 2,
		across
	);
	const parentChild = await send(owner, 'POST', '/api/knowledge/merge', {
		keep: recon,
		merge: brc
	});
	const afterMerge = await tree(owner, recon);
	check(
		'a parent and its direct child still merge, and the people move up',
		parentChild.status === 200 &&
			!afterMerge.data?.orgs?.some((org) => org.id === brc) &&
			afterMerge.data?.people?.find((person) => person.name === N.ben)?.direct === true,
		parentChild.status === 200 ? afterMerge.data : parentChild
	);

	// --- Nobody else --------------------------------------------------------------------------
	const theirs = await tree(other, corps);
	check("another account cannot open the entry's tree", theirs.status === 404, theirs);
	const theirPeople = await people(other, { connected_to_ids: [corps] });
	check(
		'another account finds nobody through it',
		theirPeople.status === 200 && theirPeople.data?.total === 0,
		theirPeople.data ?? theirPeople
	);
	const theirLink = await link(other, corps, 'part_of', recon);
	check('another account cannot file it', theirLink.status !== 200, theirLink);
	const signedOut = await fetch(`${base}/api/knowledge/entities/${corps}/tree`);
	check('signed out is refused', signedOut.status === 401, signedOut.status);
} finally {
	if (!keep) {
		await remove(await tagged());
		await dropQueuedJobs(admin, owner.userId, startedAt);
		const left = (await tagged()).length;
		console.log(left ? `cleanup left ${left} rows tagged ${tag}` : `cleaned up (${tag})`);
	} else {
		console.log(`kept rows tagged ${tag}`);
	}
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
