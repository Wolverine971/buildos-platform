// apps/web/scripts/knowledge-tidy-e2e.mjs
//
// Applying and undoing a tidy-up batch (tasker 174), through a running web server and the
// database it points at, as real signed-in accounts. FREE: it sends a hand-built batch to the
// apply route and never calls the paid read (POST /api/knowledge/entities/:id/tidy).
//
//   node apps/web/scripts/knowledge-tidy-e2e.mjs [--base http://localhost:5173] [--keep]
//
// Signs in as the test account, and as the second test account for the "nobody else can"
// checks (docs/testing/TEST_ACCOUNTS.md). Every name carries a random tag, and only rows with
// that tag (and this account's tidy-up receipts) are removed afterwards.
//
// The walk: two cards for one organization, units to file (one a level deeper), one with an
// unclear name, one junk entry, people tied to both cards → one batch merges, names the merged
// card, files (a filing under the merged-away card lands under the survivor), renames and hides
// → the survivor's tree shows everyone → a second batch that would close a loop reports it and
// changes nothing → Undo puts every piece back exactly → a second Undo is refused → the other
// account can neither apply nor undo. When the undo pieces are not in the database yet the
// batch still applies and says so; the undo checks are then reported as skipped.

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
let skipped = 0;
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

const MARK = 'Tidyfix';
const tag = `${MARK}${[...randomBytes(5)].map((b) => String.fromCharCode(97 + (b % 26))).join('')}`;
const N = {
	corps: `${tag} Corps`,
	united: `${tag} United Corps`,
	merged: `${tag} Marine Corps`,
	recon: `${tag} Recon`,
	school: `${tag} SOI`,
	schoolNew: `${tag} School of Infantry`,
	seventh: `${tag} Seventh`,
	platoon: `${tag} Platoon`,
	junk: `${tag} Battalion`,
	twinA: `${tag} Murtek`,
	twinB: `${tag} Murtek, Inc`,
	ann: `Ann Reyes${tag}`,
	ben: `Ben Stone${tag}`
};

async function tagged(word = tag) {
	const { data, error } = await admin
		.from('knowledge_entities')
		.select('id, kind, name, status, merged_into_id')
		.in('owner_user_id', [owner.userId, other.userId])
		.ilike('name', `%${word}%`);
	if (error) throw new Error(error.message);
	return data;
}
/** A table that may not exist yet (the migration is applied separately): errors are quiet. */
const quiet = async (query) => void (await query);
async function remove(rows) {
	// Receipts first: the test account stays empty, entries or not.
	for (const table of ['knowledge_merge_undo', 'knowledge_tidy_batches'])
		await quiet(admin.from(table).delete().in('owner_user_id', [owner.userId, other.userId]));
	if (!rows.length) return;
	const ids = rows.map((row) => row.id);
	const history = await admin.from('knowledge_merge_history').delete().in('kept_id', ids);
	if (history.error) console.log(`cleanup of merge history failed: ${history.error.message}`);
	await quiet(admin.from('knowledge_merge_history').delete().in('merged_id', ids));
	const { error } = await admin.from('knowledge_entities').delete().in('id', ids);
	if (error) console.log(`cleanup failed: ${error.message}`);
}
await remove(await tagged(MARK));

async function create(kind, name, extra = {}) {
	const made = await send(owner, 'POST', '/api/knowledge/entities', { kind, name, ...extra });
	if (made.status !== 200 || !made.data?.entity_id)
		throw new Error(`could not create ${name}: ${JSON.stringify(made)}`);
	return made.data.entity_id;
}
const link = (id, predicate, objectId) =>
	send(owner, 'POST', `/api/knowledge/entities/${id}/facts`, {
		facts: [{ predicate, object_id: objectId }]
	});
const tree = (who, id) => send(who, 'GET', `/api/knowledge/entities/${id}/tree`);

/** Everything about the fixtures that a batch can change, in a comparable shape. */
async function snapshot(ids) {
	const { data: entities } = await admin
		.from('knowledge_entities')
		.select('id, name, status, merged_into_id')
		.in('id', ids);
	const { data: facts } = await admin
		.from('knowledge_facts')
		.select('entity_id, predicate, object_entity_id, value_text, status')
		.eq('owner_user_id', owner.userId)
		.or(`entity_id.in.(${ids.join(',')}),object_entity_id.in.(${ids.join(',')})`);
	const line = (row) => JSON.stringify(row, Object.keys(row).sort());
	return {
		entities: (entities ?? []).map(line).sort(),
		facts: (facts ?? []).map(line).sort()
	};
}

try {
	const corps = await create('org', N.corps);
	const united = await create('org', N.united);
	const recon = await create('org', N.recon);
	const school = await create('org', N.school);
	const seventh = await create('org', N.seventh);
	const platoon = await create('org', N.platoon);
	const junk = await create('org', N.junk);
	await create('org', N.twinA);
	await create('org', N.twinB);
	const ann = await create('person', N.ann, { know: true });
	const ben = await create('person', N.ben, { know: true });
	const ties = [await link(ann, 'works_at', united), await link(ben, 'works_at', school)];
	if (ties.some((answer) => answer.status !== 200)) check('fixtures: people tied', false, ties);
	await dropQueuedJobs(admin, owner.userId, startedAt);
	const all = [corps, united, recon, school, seventh, platoon, junk, ann, ben];
	const before = await snapshot(all);

	// --- Free reads around the feature --------------------------------------------------------
	const status = await send(owner, 'GET', `/api/knowledge/entities/${corps}/tidy`);
	check(
		'the screen before the press knows how many runs are left and the price, for free',
		status.status === 200 &&
			Number.isInteger(status.data?.runs_left) &&
			status.data?.daily_runs >= status.data?.runs_left &&
			status.data?.estimate_usd > 0,
		status
	);
	const groups = await send(owner, 'GET', '/api/knowledge/tidy/groups');
	check(
		'look-alike organizations come back as a group',
		groups.status === 200 &&
			groups.data?.groups?.some(
				(group) => group.names.includes(N.twinA) && group.names.includes(N.twinB)
			),
		groups.data ?? groups
	);

	// --- Apply --------------------------------------------------------------------------------
	const batch = {
		entity_id: corps,
		merges: [{ keep_id: corps, ids: [united], name: N.merged }],
		file: [
			{ id: recon, parent_id: united }, // its parent is being merged away
			{ id: school, parent_id: corps },
			{ id: seventh, parent_id: corps },
			{ id: platoon, parent_id: seventh }
		],
		rename: [{ id: school, name: N.schoolNew }],
		hide: [junk]
	};
	const refused = await send(other, 'POST', '/api/knowledge/tidy/apply', batch);
	check('another account cannot apply a batch to these entries', refused.status === 400, refused);
	const signedOut = await send(null, 'POST', '/api/knowledge/tidy/apply', batch);
	check('signed out is refused', signedOut.status === 401, signedOut.status);
	check(
		'a refused batch changed nothing',
		JSON.stringify(await snapshot(all)) === JSON.stringify(before)
	);

	const applied = await send(owner, 'POST', '/api/knowledge/tidy/apply', batch);
	check(
		'the batch applies: 1 merged, 4 filed, 2 renamed, 1 hidden, nothing left over',
		applied.status === 200 &&
			applied.data?.merged === 1 &&
			applied.data?.filed === 4 &&
			applied.data?.renamed === 2 &&
			applied.data?.hidden === 1 &&
			applied.data?.problems?.length === 0,
		applied
	);
	const rows = new Map((await tagged()).map((row) => [row.id, row]));
	check(
		'the second card is merged into the first, which carries the picked name',
		rows.get(united)?.status === 'merged' &&
			rows.get(united)?.merged_into_id === corps &&
			rows.get(corps)?.name === N.merged,
		[rows.get(united), rows.get(corps)]
	);
	check(
		'the unclear name is replaced and the junk entry is hidden',
		rows.get(school)?.name === N.schoolNew && rows.get(junk)?.status === 'hidden',
		[rows.get(school), rows.get(junk)]
	);
	const { data: aliases } = await admin
		.from('knowledge_facts')
		.select('entity_id, value_text')
		.eq('owner_user_id', owner.userId)
		.eq('predicate', 'alias')
		.in('entity_id', [corps, school]);
	const known = (id) =>
		(aliases ?? []).filter((a) => a.entity_id === id).map((a) => a.value_text);
	check(
		'every old name stays findable as "also known as"',
		known(corps).includes(N.corps) &&
			known(corps).includes(N.united) &&
			known(school).includes(N.school),
		aliases
	);
	const after = await tree(owner, corps);
	const under = new Set((after.data?.orgs ?? []).map((org) => org.id));
	check(
		'everything filed sits under the merged card, one of them a level deeper',
		after.status === 200 && [recon, school, seventh, platoon].every((id) => under.has(id)),
		after.data?.orgs ?? after
	);
	const who = new Set((after.data?.people ?? []).map((person) => person.id));
	check(
		'its people list now has the person from the merged-away card and the one under the school',
		who.has(ann) && who.has(ben),
		after.data?.people
	);

	// --- A batch that cannot be done says why --------------------------------------------------
	const loop = await send(owner, 'POST', '/api/knowledge/tidy/apply', {
		entity_id: corps,
		file: [{ id: corps, parent_id: platoon }]
	});
	check(
		'a filing that would close a loop is reported in plain words and nothing is filed',
		loop.status === 200 &&
			loop.data?.filed === 0 &&
			loop.data?.problems?.length === 1 &&
			String(loop.data.problems[0]).includes('was not filed'),
		loop
	);
	const stale = await send(owner, 'POST', '/api/knowledge/tidy/apply', {
		entity_id: corps,
		hide: [united]
	});
	check(
		'a stale screen (an entry that was merged away meanwhile) is refused whole',
		stale.status === 400 && String(stale.error).includes('Run Tidy up again'),
		stale
	);

	// --- Undo ---------------------------------------------------------------------------------
	if (!applied.data?.undoable || !applied.data?.batch_id) {
		skipped = 5;
		check(
			'without the undo pieces in the database the batch says Undo is not available',
			applied.data?.undoable === false && applied.data?.batch_id === null,
			applied.data
		);
	} else {
		const theirs = await send(
			other,
			'POST',
			`/api/knowledge/tidy/${applied.data.batch_id}/undo`
		);
		check('another account cannot undo it', theirs.status === 404, theirs);
		const undone = await send(
			owner,
			'POST',
			`/api/knowledge/tidy/${applied.data.batch_id}/undo`
		);
		check(
			'Undo puts back 1 merge, 4 filings, 2 names and 1 hidden entry',
			undone.status === 200 &&
				undone.data?.unmerged === 1 &&
				undone.data?.unfiled === 4 &&
				undone.data?.renamed_back === 2 &&
				undone.data?.restored === 1 &&
				undone.data?.problems?.length === 0,
			undone
		);
		const restored = await snapshot(all);
		check(
			'every entry, name, link and "also known as" is exactly as it was before the batch',
			JSON.stringify(restored) === JSON.stringify(before),
			{
				entities: restored.entities.filter((line) => !before.entities.includes(line)),
				facts_now: restored.facts.filter((line) => !before.facts.includes(line)),
				facts_before: before.facts.filter((line) => !restored.facts.includes(line))
			}
		);
		const back = await tree(owner, united);
		check(
			'the merged-away card is a card again, with its person',
			back.status === 200 && (back.data?.people ?? []).some((person) => person.id === ann),
			back.data?.people ?? back
		);
		const twice = await send(
			owner,
			'POST',
			`/api/knowledge/tidy/${applied.data.batch_id}/undo`
		);
		check(
			'a second Undo is refused in plain words',
			twice.status === 400 && String(twice.error).includes('already undone'),
			twice
		);
	}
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

if (skipped)
	console.log(
		`\n${skipped} undo checks SKIPPED: the undo pieces are not in this database (migration not applied).`
	);
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks that ran passed');
process.exit(failures ? 1 : 0);
