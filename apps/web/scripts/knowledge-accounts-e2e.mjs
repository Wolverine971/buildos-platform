// apps/web/scripts/knowledge-accounts-e2e.mjs
//
// The accounts board (/knowledge/accounts) and the Instagram import, against a running web
// server and the database it points at, signed in as the test account
// (docs/testing/TEST_ACCOUNTS.md). Free: no model or search.
//
//   node apps/web/scripts/knowledge-accounts-e2e.mjs [--base http://localhost:5174] [--keep]
//   --seed-only: just make the people (unmerged) to look at in the browser; rerun without it to
//   check and clean up.
//
// Makes a phone contact ("Quillon Varga") and a LinkedIn person ("Quillon Vargason"), imports an
// Instagram export (the mutual follow @quillonvarga, a DM with "Quillon Varga", and a second pair
// for "Not them"), then checks: the board pairs the rows and says what each pairing adds; the DM
// lands on the phone card without blocking the @quillonvarga pairing; the Instagram link keys the
// new person; "Not on Facebook" saves and undoes; "Not them" sticks; two merges leave one card
// with the phone, LinkedIn and Instagram, the phone name as "also known as", and the "not on"
// answer carried over; the card's LinkedIn picker still searches. Deletes what it made.

import { gzipSync } from 'node:zlib';
import {
	createAdmin,
	dropQueuedJobs,
	readWebEnv,
	signInTestAccount
} from './lib/test-accounts.mjs';

const args = process.argv.slice(2);
const base = args.includes('--base') ? args[args.indexOf('--base') + 1] : 'http://localhost:5174';
const seedOnly = args.includes('--seed-only');
const keep = args.includes('--keep') || seedOnly;
const PHONE_NAME = 'Quillon Varga';
const LINKEDIN_NAME = 'Quillon Vargason';
const HANDLE = 'quillonvarga';
const OTHER_PHONE = 'Zedmond Quarrie';
const OTHER_HANDLE = 'zedmondquarrie';
const NAMES = [PHONE_NAME, LINKEDIN_NAME, `@${HANDLE}`, OTHER_PHONE, `@${OTHER_HANDLE}`];
const FILE_NAME = 'AE2E-instagram-accounts.zip';

const env = readWebEnv();
const admin = createAdmin(env);
const me = await signInTestAccount({ which: 'main', base, env, admin });
const startedAt = new Date().toISOString();
let failures = 0;
function check(label, ok, detail) {
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`);
	if (!ok) {
		failures++;
		if (detail !== undefined) console.log('     ', JSON.stringify(detail).slice(0, 700));
	}
}

async function sweep() {
	const { data } = await admin
		.from('knowledge_entities')
		.select('id')
		.eq('owner_user_id', me.userId)
		.in('name', NAMES);
	const ids = (data ?? []).map((r) => r.id);
	if (ids.length) {
		await admin.from('knowledge_facts').delete().in('object_entity_id', ids);
		await admin.from('knowledge_merge_candidates').delete().in('entity_a', ids);
		await admin.from('knowledge_merge_candidates').delete().in('entity_b', ids);
		await admin
			.from('knowledge_entities')
			.update({ merged_into_id: null, status: 'active' })
			.in('id', ids);
		await admin.from('knowledge_entities').delete().in('id', ids);
	}
	await admin
		.from('knowledge_sources')
		.delete()
		.eq('owner_user_id', me.userId)
		.eq('title', FILE_NAME);
	await admin
		.from('knowledge_runs')
		.delete()
		.eq('owner_user_id', me.userId)
		.eq('run_type', 'import')
		.eq('input->>file_name', FILE_NAME);
}
await sweep();

const { data: self } = await admin
	.from('knowledge_entities')
	.select('id')
	.eq('owner_user_id', me.userId)
	.eq('is_self', true)
	.maybeSingle();
if (!self) throw new Error('The test account has no self card; open /knowledge once as it.');

const person = async (name) =>
	(
		await admin
			.from('knowledge_entities')
			.insert({
				kind: 'person',
				name,
				scope: 'private',
				owner_user_id: me.userId,
				created_via: 'import'
			})
			.select('id')
			.single()
	).data.id;
const fact = (row) =>
	admin
		.from('knowledge_facts')
		.insert({ scope: 'private', owner_user_id: me.userId, created_via: 'import', ...row });
const idOf = async (name) =>
	(
		await admin
			.from('knowledge_entities')
			.select('id')
			.eq('owner_user_id', me.userId)
			.eq('name', name)
			.eq('status', 'active')
			.maybeSingle()
	).data?.id ?? null;
const board = async () => (await me.call('GET', '/api/knowledge/accounts')).data;
const rowOf = (b, id) => b?.rows?.find((r) => r.id === id);

try {
	const phoneId = await person(PHONE_NAME);
	const linkedinId = await person(LINKEDIN_NAME);
	const otherPhoneId = await person(OTHER_PHONE);
	for (const [id, number] of [
		[phoneId, '+14065550142'],
		[otherPhoneId, '+14065550199']
	]) {
		await fact({
			entity_id: self.id,
			predicate: 'knows',
			object_entity_id: id,
			qualifiers: { via: 'phone' }
		});
		await fact({ entity_id: id, predicate: 'phone', value_text: number });
	}
	await fact({
		entity_id: self.id,
		predicate: 'knows',
		object_entity_id: linkedinId,
		qualifiers: { via: 'linkedin' }
	});
	await fact({
		entity_id: linkedinId,
		predicate: 'profile_url',
		value_text: 'https://linkedin.com/in/quillon-vargason',
		qualifiers: { platform: 'linkedin' }
	});
	await admin.from('knowledge_entity_keys').insert({
		entity_id: linkedinId,
		key_type: 'linkedin',
		key_value: 'in/quillon-vargason',
		scope: 'private',
		owner_user_id: me.userId
	});

	// What the browser sends after reading an Instagram ZIP (parseInstagramExport).
	const igContact = (name, handle, instagram) => ({
		name,
		emails: [],
		phones: [],
		addresses: [],
		urls: handle ? [{ label: 'instagram', value: `https://instagram.com/${handle}` }] : [],
		instagram: { ...(handle ? { handle } : {}), ...instagram }
	});
	const form = new FormData();
	form.set(
		'contacts',
		new Blob([
			gzipSync(
				JSON.stringify({
					format: 'instagram_zip',
					skipped: 0,
					contacts: [
						igContact(`@${HANDLE}`, HANDLE, { mutual: true, dm: false }),
						igContact(PHONE_NAME, null, { mutual: false, dm: true }),
						igContact(`@${OTHER_HANDLE}`, OTHER_HANDLE, { mutual: true, dm: false })
					]
				})
			)
		])
	);
	form.set('file_name', FILE_NAME);
	const imported = await fetch(`${base}/api/knowledge/import`, {
		method: 'POST',
		headers: { cookie: me.cookie, origin: base },
		body: form
	}).then((r) => r.json());
	check(
		'Instagram import: two new accounts, the DM lands on the phone card',
		imported?.data?.people_created === 2 && imported?.data?.people_matched === 1,
		imported
	);
	const igId = await idOf(`@${HANDLE}`);
	const otherIgId = await idOf(`@${OTHER_HANDLE}`);
	const { data: igKeys } = await admin
		.from('knowledge_entity_keys')
		.select('key_type, key_value')
		.eq('entity_id', igId ?? '00000000-0000-0000-0000-000000000000');
	check(
		'the Instagram link keys the new person',
		igKeys?.some(
			(k) => k.key_type === 'url' && k.key_value === `https://instagram.com/${HANDLE}`
		),
		igKeys
	);

	if (seedOnly) {
		console.log(`seeded: phone ${phoneId}, LinkedIn ${linkedinId}, Instagram ${igId}`);
		process.exit(0);
	}

	let b = await board();
	const phoneRow = rowOf(b, phoneId);
	// The DM landed on the phone card by its exact name. You already know them (by phone), so
	// it adds nothing there and must not stand in the way of the @handle pairing below.
	check(
		'board: the phone card is still just phone until you say "same"',
		JSON.stringify(phoneRow?.has) === '["phone"]',
		phoneRow
	);
	const sugg = Object.fromEntries((phoneRow?.suggestions ?? []).map((s) => [s.id, s.adds]));
	check(
		'board: the phone card pairs with the LinkedIn person and the @handle, saying what each adds',
		JSON.stringify(sugg[linkedinId]) === '["linkedin"]' &&
			JSON.stringify(sugg[igId]) === '["instagram"]',
		phoneRow?.suggestions
	);
	check(
		'board: a second phone contact pairs with its @handle',
		rowOf(b, otherPhoneId)?.suggestions?.some((s) => s.id === otherIgId),
		rowOf(b, otherPhoneId)
	);

	const off = await me.call('POST', '/api/knowledge/accounts/absent', {
		entity_id: phoneId,
		platform: 'facebook',
		absent: true
	});
	b = await board();
	check(
		'"Not on Facebook" saves',
		off.status === 200 && rowOf(b, phoneId)?.absent?.includes('facebook'),
		off
	);
	await me.call('POST', '/api/knowledge/accounts/absent', {
		entity_id: phoneId,
		platform: 'facebook',
		absent: false
	});
	b = await board();
	check(
		'…and undoes',
		!rowOf(b, phoneId)?.absent?.includes('facebook'),
		rowOf(b, phoneId)?.absent
	);
	await me.call('POST', '/api/knowledge/accounts/absent', {
		entity_id: phoneId,
		platform: 'facebook',
		absent: true
	});
	const refused = await me.call('POST', '/api/knowledge/accounts/absent', {
		entity_id: phoneId,
		platform: 'myspace',
		absent: true
	});
	check('an unknown platform is refused', refused.status === 400, refused);

	await me.call('PATCH', '/api/knowledge/merge', { entity_ids: [otherPhoneId, otherIgId] });
	b = await board();
	check(
		'"Not them" keeps the pair apart',
		!rowOf(b, otherPhoneId)?.suggestions?.some((s) => s.id === otherIgId),
		rowOf(b, otherPhoneId)
	);

	// "Same" twice, the way the board does it: the LinkedIn card keeps its name.
	const m1 = await me.call('POST', '/api/knowledge/merge', { keep: linkedinId, merge: phoneId });
	const m2 = await me.call('POST', '/api/knowledge/merge', { keep: linkedinId, merge: igId });
	check('both merges save', m1.status === 200 && m2.status === 200, [m1, m2]);
	b = await board();
	const one = rowOf(b, linkedinId);
	check(
		'one row: phone, LinkedIn and the real Instagram handle, nothing left to pair',
		JSON.stringify(one?.has) === '["phone","linkedin","instagram"]' &&
			JSON.stringify(one?.weak) === '[]' &&
			one?.values?.instagram === HANDLE &&
			!rowOf(b, phoneId) &&
			!rowOf(b, igId),
		one
	);
	check(
		'the "not on Facebook" answer moved to the kept card',
		one?.absent?.includes('facebook'),
		one?.absent
	);
	const card = await me.call('GET', `/api/knowledge/entities/${linkedinId}`);
	const facts = card.data?.facts ?? [];
	check(
		'the card: phone, LinkedIn, Instagram, and the phone name as also known as',
		facts.some((f) => f.predicate === 'phone') &&
			facts.some((f) => f.predicate === 'profile_url' && /linkedin/.test(f.value)) &&
			facts.some((f) => f.predicate === 'profile_url' && /instagram/.test(f.value)) &&
			facts.some((f) => f.predicate === 'alias' && f.value === PHONE_NAME),
		facts.map((f) => [f.predicate, f.value])
	);

	const picker = await me.call(
		'GET',
		`/api/knowledge/entities/${otherPhoneId}/linkedin-match?q=vargas`
	);
	check(
		'the card LinkedIn picker still searches',
		picker.data?.people?.[0]?.id === linkedinId,
		picker
	);
} finally {
	if (!keep) {
		await sweep();
		await dropQueuedJobs(admin, me.userId, startedAt);
		const { count } = await admin
			.from('knowledge_entities')
			.select('id', { count: 'exact', head: true })
			.eq('owner_user_id', me.userId)
			.in('name', NAMES);
		console.log(`cleaned up (fixtures left: ${count})`);
	}
}
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
