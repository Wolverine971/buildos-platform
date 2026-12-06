// Run against a started local cluster kept by pnpm db:rehearse --keep.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';

const { Client } = createRequire(new URL('../../apps/worker/package.json', import.meta.url))('pg');
const dir = process.argv[2];
assert.match(dir ?? '', /^\/(private\/)?tmp\/buildos-rehearsal-[\w]+$/);
const connections = Array.from({ length: 3 }, () => new Client({
	host: dir + '/socket', port: 5432, user: 'postgres', database: 'postgres', ssl: false
}));
const [admin, holder, waiter] = connections;
const user = randomUUID(), actor = randomUUID(), project = randomUUID(), doc = randomUUID();
const queryValue = async (client, sql, args) => (await client.query({
	text: sql, values: args, rowMode: 'array'
})).rows[0][0];

async function startWriter(client, asMember = false, sub = user) {
	const role = asMember ? 'authenticated' : 'service_role';
	await client.query('BEGIN');
	await client.query("SET LOCAL statement_timeout = '6s'");
	await client.query(asMember ? 'SET LOCAL ROLE authenticated' : 'SET LOCAL ROLE service_role');
	await client.query("SELECT set_config('request.jwt.claims', $1, true)", [
		JSON.stringify({ role, sub })
	]);
}

// Inspect actual wait dependencies so scheduler timing cannot produce a false pass.
async function waitForBlock() {
	const deadline = Date.now() + 4000;
	do {
		if (await queryValue(admin, 'SELECT $1::int = ANY(pg_blocking_pids($2))',
			[holder.processID, waiter.processID])) return;
		await sleep(20);
	} while (Date.now() < deadline);
	throw Error('Second writer did not wait for the first writer');
}

let restoreRole = false;
try {
	for (const client of connections) await client.connect();
	// pg_dump omits global role attributes. Match hosted service_role for the fixture.
	if (!await queryValue(admin, "SELECT rolbypassrls FROM pg_roles WHERE rolname='service_role'")) {
		await admin.query('ALTER ROLE service_role BYPASSRLS');
		restoreRole = true;
	}
	const email = user + '@example.test';
	await admin.query('BEGIN');
	await admin.query('INSERT INTO auth.users(id,email) VALUES ($1,$2)', [user, email]);
	await admin.query('INSERT INTO public.users(id,email) VALUES ($1,$2)', [user, email]);
	await admin.query("INSERT INTO public.onto_actors(id,kind,name,user_id) VALUES ($1,'human','Probe',$2)", [actor,user]);
	await admin.query("INSERT INTO public.onto_projects(id,name,type_key,created_by) VALUES ($1,'Probe','project.default',$2)", [project,actor]);
	const hash = await queryValue(admin, `INSERT INTO public.onto_documents(id,project_id,title,type_key,content,created_by)
		VALUES ($1,$2,'Probe','document.default','# Probe',$3) RETURNING content_hash`, [doc,project,actor]);
	await admin.query('COMMIT');

	const outline = { content_hash: hash, headings: [] };
	const refresh = (client, value = outline, expectedHash = hash) => queryValue(client,
		'SELECT public.onto_document_refresh_outline($1,$2,$3)', [doc,expectedHash,value]);
	const tree = (client, version) => queryValue(client,
		"SELECT public.onto_project_doc_structure_update_atomic($1,$2,$3,'reorder',$4,$5)",
		[project,version,{ root: [{ id: doc }], version: version + 1 },actor,
			JSON.stringify([{ document_id: doc, children: [] }])]);

	await startWriter(holder);
	await startWriter(waiter);
	assert.equal(await queryValue(holder, 'SELECT public.onto_lock_project_for_write($1)', [project]), true);
	const outlineWaiting = refresh(waiter);
	outlineWaiting.catch(() => {});
	await waitForBlock();
	// The waiting outline writer must leave the document row available to the tree writer.
	await holder.query('SELECT id FROM public.onto_documents WHERE id=$1 FOR UPDATE NOWAIT', [doc]);
	assert.equal((await tree(holder, 1)).version, 2);
	await holder.query('COMMIT');
	assert.equal(await outlineWaiting, true);
	await waiter.query('COMMIT');

	await startWriter(holder, true);
	await startWriter(waiter);
	const nextOutline = { ...outline, headings: [{ text: 'Probe' }] };
	assert.equal(await refresh(holder, nextOutline), true);
	const treeWaiting = tree(waiter, 2);
	treeWaiting.catch(() => {});
	await waitForBlock();
	await holder.query('COMMIT');
	assert.equal((await treeWaiting).version, 3);
	await waiter.query('COMMIT');

	assert.deepEqual(await queryValue(admin, 'SELECT outline FROM public.onto_documents WHERE id=$1', [doc]), nextOutline);
	assert.deepEqual(await queryValue(admin, 'SELECT children FROM public.onto_documents WHERE id=$1', [doc]), { children: [] });
	assert.equal(await queryValue(admin, 'SELECT count(*)::int FROM public.onto_project_structure_history WHERE project_id=$1 AND version IN (2,3)', [project]), 2);
	assert.equal(await refresh(admin, nextOutline), false);
	assert.equal(await refresh(admin, { content_hash: 'old' }, 'old'), false);
	assert.equal(await refresh(admin, { content_hash: 'wrong' }), false);
	await startWriter(holder, true, randomUUID());
	assert.equal(await refresh(holder), false);
	await holder.query('ROLLBACK');
	assert.equal(await queryValue(admin, "SELECT has_function_privilege('anon','public.onto_document_refresh_outline(uuid,text,jsonb)','EXECUTE')"), false);
	await admin.query('UPDATE public.onto_documents SET deleted_at=now() WHERE id=$1', [doc]);
	assert.equal(await refresh(admin), false);
	console.log('Both lock orders, saved writes, duplicate, stale, mismatched and deleted document checks passed.');
} finally {
	if (restoreRole) await admin.query('ALTER ROLE service_role NOBYPASSRLS');
	await Promise.allSettled(connections.map(client => client.end()));
}
