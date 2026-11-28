// apps/web/scripts/knowledge-linkedin-match-e2e.mjs
//
// Social profiles + "Match to LinkedIn" against a running web server and the database it points
// at, signed in as the test account (docs/testing/TEST_ACCOUNTS.md). Free: no model or search.
//
//   node apps/web/scripts/knowledge-linkedin-match-e2e.mjs [--base http://localhost:5174] [--keep]
//   --seed-only: just make the two people (unmerged) to look at in the browser; rerun without
//   it to check and clean up.
//
// Makes a phone contact ("Quillon Varga", known via phone) and a LinkedIn person ("Quillon
// Vargason", with a LinkedIn key), then checks: the match count and queue pair them, the card
// picker suggests and searches, an Instagram handle saves as a clean link with its platform, a
// profile link saved without a platform gets one, and merging leaves one card with the phone
// number, the LinkedIn link and the phone name as "also known as". Deletes what it made.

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

const env = readWebEnv();
const admin = createAdmin(env);
const me = await signInTestAccount({ which: 'main', base, env, admin });
const startedAt = new Date().toISOString();
let failures = 0;
function check(label, ok, detail) {
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`);
	if (!ok) {
		failures++;
		if (detail !== undefined) console.log('     ', JSON.stringify(detail).slice(0, 600));
	}
}

async function sweep() {
	const { data } = await admin
		.from('knowledge_entities')
		.select('id')
		.eq('owner_user_id', me.userId)
		.in('name', [PHONE_NAME, LINKEDIN_NAME]);
	const ids = (data ?? []).map((r) => r.id);
	if (!ids.length) return;
	await admin.from('knowledge_facts').delete().in('object_entity_id', ids);
	await admin.from('knowledge_merge_candidates').delete().in('entity_a', ids);
	await admin.from('knowledge_merge_candidates').delete().in('entity_b', ids);
	await admin.from('knowledge_entities').update({ merged_into_id: null }).in('id', ids);
	await admin.from('knowledge_entities').delete().in('id', ids);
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
	admin.from('knowledge_facts').insert({ scope: 'private', owner_user_id: me.userId, ...row });

const phoneId = await person(PHONE_NAME);
const linkedinId = await person(LINKEDIN_NAME);

try {
	await fact({
		entity_id: self.id,
		predicate: 'knows',
		object_entity_id: phoneId,
		qualifiers: { via: 'phone' },
		created_via: 'import'
	});
	await fact({
		entity_id: phoneId,
		predicate: 'phone',
		value_text: '+14065550142',
		created_via: 'import'
	});
	await fact({
		entity_id: self.id,
		predicate: 'knows',
		object_entity_id: linkedinId,
		qualifiers: { via: 'linkedin' },
		created_via: 'import'
	});
	await fact({
		entity_id: linkedinId,
		predicate: 'profile_url',
		value_text: 'https://linkedin.com/in/quillon-vargason',
		qualifiers: { platform: 'LinkedIn' },
		created_via: 'import'
	});
	await admin.from('knowledge_entity_keys').insert({
		entity_id: linkedinId,
		key_type: 'linkedin',
		key_value: 'in/quillon-vargason',
		scope: 'private',
		owner_user_id: me.userId
	});

	if (seedOnly) {
		console.log(`seeded: phone ${phoneId}, LinkedIn ${linkedinId}`);
		process.exit(0);
	}
	const count = await me.call('GET', '/api/knowledge/linkedin-match?count=1');
	check('count sees the phone contact as matchable', count.data?.matchable >= 1, count);

	const queue = await me.call('GET', '/api/knowledge/linkedin-match');
	const item = queue.data?.items?.find((i) => i.person.id === phoneId);
	check(
		'queue pairs the phone contact with its LinkedIn twin',
		item?.candidates?.[0]?.id === linkedinId &&
			item.candidates[0].linkedin === 'in/quillon-vargason',
		queue.data
	);
	const skipped = await me.call('GET', `/api/knowledge/linkedin-match?skip=${phoneId}`);
	check(
		'skip leaves it out',
		!skipped.data?.items?.some((i) => i.person.id === phoneId),
		skipped.data?.items?.map((i) => i.person.name)
	);

	const picker = await me.call('GET', `/api/knowledge/entities/${phoneId}/linkedin-match`);
	check(
		'card picker suggests the look-alike',
		picker.data?.people?.[0]?.id === linkedinId,
		picker
	);
	const search = await me.call(
		'GET',
		`/api/knowledge/entities/${phoneId}/linkedin-match?q=vargas`
	);
	check('card picker searches by name', search.data?.people?.[0]?.id === linkedinId, search);
	const miss = await me.call('GET', `/api/knowledge/entities/${phoneId}/linkedin-match?q=zzqx`);
	check('a name nobody has finds nothing', miss.data?.people?.length === 0, miss);

	// What the card's add form sends for Instagram "@quillonv" (parseSocialProfile).
	const ig = await me.call('POST', `/api/knowledge/entities/${phoneId}/facts`, {
		facts: [
			{
				predicate: 'profile_url',
				value: 'https://instagram.com/quillonv',
				qualifiers: { platform: 'instagram' }
			}
		]
	});
	check('Instagram saves', ig.data?.facts?.added === 1, ig);
	// Saved without a platform (an agent or research): the store names it from the link.
	await me.call('POST', `/api/knowledge/entities/${phoneId}/facts`, {
		facts: [{ predicate: 'profile_url', value: 'https://twitter.com/quillonv' }]
	});
	const card = await me.call('GET', `/api/knowledge/entities/${phoneId}`);
	const profiles = (card.data?.facts ?? []).filter((f) => f.predicate === 'profile_url');
	check(
		'profiles carry their platform',
		profiles.some((f) => f.qualifiers?.platform === 'instagram') &&
			profiles.some((f) => f.qualifiers?.platform === 'x'),
		profiles.map((f) => [f.value, f.qualifiers])
	);

	const merged = await me.call('POST', '/api/knowledge/merge', {
		keep: linkedinId,
		merge: phoneId
	});
	check('"Same person" merges into the LinkedIn card', merged.status === 200, merged);
	const after = await me.call('GET', `/api/knowledge/entities/${linkedinId}`);
	const facts = after.data?.facts ?? [];
	check(
		'one card: phone, LinkedIn, Instagram and the phone name as also known as',
		facts.some((f) => f.predicate === 'phone') &&
			facts.some((f) => f.predicate === 'profile_url' && /linkedin/.test(f.value)) &&
			facts.some((f) => f.predicate === 'profile_url' && /instagram/.test(f.value)) &&
			facts.some((f) => f.predicate === 'alias' && f.value === PHONE_NAME),
		facts.map((f) => [f.predicate, f.value])
	);
	const gone = await me.call('GET', '/api/knowledge/linkedin-match');
	check(
		'matched contact leaves the queue',
		!gone.data?.items?.some((i) => i.person.id === phoneId),
		gone.data?.items?.map((i) => i.person.name)
	);
} finally {
	if (!keep) {
		await sweep();
		await dropQueuedJobs(admin, me.userId, startedAt);
		console.log('cleaned up');
	}
}
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
