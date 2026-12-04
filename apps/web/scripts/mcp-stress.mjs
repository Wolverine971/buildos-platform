#!/usr/bin/env node
// apps/web/scripts/mcp-stress.mjs
//
// Live stress test for the BuildOS remote MCP connector (/mcp/buildos), run as the two
// standing test accounts only (docs/testing/TEST_ACCOUNTS.md). It mints its own agent keys
// through the app's real key API (POST /api/agent-call/callers, signed in as the test user),
// builds a throwaway "MCPX ·" project, hammers every tool, then deletes every key and fixture
// and checks the accounts are back to their standing contents.
//
// Probe groups:
//   A  protocol / transport        B  auth, scopes, profiles
//   C  every tool x bad inputs      D  write correctness + concurrency
//   E  cross-user and project-key isolation
//   F  unknown / near-miss tool names
//
// No paid model work: question columns (ai), knowledge research, and anything that would
// notify a real person are not called; calendar writes always go with dry_run: true.
// Background jobs the fixtures queue (document mentions, etc.) are dropped while still
// pending, matched to this run's own project/document/task ids so another session using the
// test account keeps its jobs. Entity embeddings start within a second of each write and
// cannot be dropped in time; the cleanup report lists how many ran (fractions of a cent).
//
// Usage (from apps/web):
//   node scripts/mcp-stress.mjs                     # all groups against production
//   MCP_STRESS_BASE_URL=http://localhost:5173 node scripts/mcp-stress.mjs
//   node scripts/mcp-stress.mjs --only=A,B          # subset (fixtures are still made + removed)
//   MCP_STRESS_REPORT=/tmp/mcpx.json node scripts/mcp-stress.mjs   # also write a JSON report
//
// Exit code is non-zero if any check fails or cleanup is incomplete.

import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createAdmin, readWebEnv, signInTestAccount } from './lib/test-accounts.mjs';

const BASE = (process.env.MCP_STRESS_BASE_URL || 'https://build-os.com').replace(/\/$/, '');
const MCP = `${BASE}/mcp/buildos`;
const ONLY = (process.argv.find((a) => a.startsWith('--only=')) ?? '--only=A,B,C,D,E,F')
	.slice(7)
	.toUpperCase()
	.split(',');
const RUN = Date.now().toString(36);
const PREFIX = 'MCPX ·';
const LEGACY_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05', '2024-10-07'];
const MODERN = '2026-07-28';
const DEFAULT_VERSION = '2025-11-25';

// ---------------------------------------------------------------------------- reporting

const results = [];
let group = '?';
const color = (c, s) => `\x1b[${c}m${s}\x1b[0m`;
const snip = (v, n = 220) => {
	const s = typeof v === 'string' ? v : JSON.stringify(v);
	return (s ?? '').replace(/\s+/g, ' ').slice(0, n);
};
function record(status, name, detail = '', extra = {}) {
	results.push({ group, status, name, detail: snip(detail, 400), ...extra });
	const tag =
		status === 'PASS'
			? color(32, 'PASS')
			: status === 'FAIL'
				? color(31, 'FAIL')
				: status === 'SKIP'
					? color(33, 'SKIP')
					: color(36, 'NOTE');
	console.log(`  ${tag} [${group}] ${name}${detail ? `  ${snip(detail)}` : ''}`);
}
const pass = (n, d, x) => record('PASS', n, d, x);
const fail = (n, d, x) => record('FAIL', n, d, x);
const skip = (n, d) => record('SKIP', n, d);
const note = (n, d) => record('NOTE', n, d);
const check = (cond, n, d, x) => (cond ? pass(n, d, x) : fail(n, d, x));
function section(letter, title) {
	group = letter;
	console.log(`\n${color(1, `[${letter}] ${title}`)}`);
}

// ---------------------------------------------------------------------------- transport

let rpcId = 1;
async function post({
	token,
	body,
	rawBody,
	headers = {},
	query = '',
	accept = 'application/json, text/event-stream',
	version = DEFAULT_VERSION,
	timeoutMs = 60_000
}) {
	const h = { 'Content-Type': 'application/json', ...headers };
	if (accept !== null) h.Accept = accept;
	if (version !== null) h['MCP-Protocol-Version'] = version;
	if (token) h.Authorization = `Bearer ${token}`;
	const started = Date.now();
	try {
		const res = await fetch(`${MCP}${query}`, {
			method: 'POST',
			headers: h,
			body: rawBody ?? JSON.stringify(body),
			signal: AbortSignal.timeout(timeoutMs)
		});
		const text = await res.text();
		let json = null;
		try {
			json = text ? JSON.parse(text) : null;
		} catch {
			/* non-JSON body */
		}
		return { status: res.status, headers: res.headers, text, json, ms: Date.now() - started };
	} catch (error) {
		return { status: 0, headers: new Headers(), text: String(error), json: null, ms: Date.now() - started };
	}
}

const rpc = (token, method, params, opts = {}) =>
	post({
		token,
		body: { jsonrpc: '2.0', id: rpcId++, method, ...(params !== undefined ? { params } : {}) },
		...opts
	});

function modern(token, method, params = {}, headers = {}, query = '') {
	return post({
		token,
		version: MODERN,
		query,
		headers: { 'Mcp-Method': method, ...headers },
		body: {
			jsonrpc: '2.0',
			id: rpcId++,
			method,
			params: {
				...params,
				_meta: {
					'io.modelcontextprotocol/protocolVersion': MODERN,
					'io.modelcontextprotocol/clientInfo': { name: 'mcpx-stress', version: RUN },
					'io.modelcontextprotocol/clientCapabilities': {}
				}
			}
		}
	});
}

/** tools/call; returns the raw response plus the parsed tool outcome. */
async function tool(token, name, args, opts = {}) {
	const r = await rpc(token, 'tools/call', { name, arguments: args }, opts);
	const result = r.json?.result;
	const sc = result?.structuredContent ?? null;
	const rpcError = r.json?.error ?? null;
	const isError = Boolean(result?.isError || rpcError || r.status !== 200 || sc?.ok === false);
	const err = sc?.error ?? rpcError ?? null;
	const message =
		(typeof err?.message === 'string' && err.message) ||
		(typeof err === 'string' && err) ||
		(r.status !== 200 ? r.text : '');
	return { ...r, sc, result, rpcError, isError, err, message, data: sc?.result ?? sc };
}

// Internals an agent should never see: stacks, file paths, SQL / PostgREST errors, table names.
const LEAK =
	/(\n\s+at\s|\bat\s+\S+\s+\(|\.ts:\d+|\.js:\d+|node_modules|PGRST\d+|SQLSTATE|syntax error at|invalid input syntax|violates [a-z ]*constraint|relation "|column "|duplicate key|null value in column|\bpostgres\b|\bsupabase\b|\bonto_(tasks|documents|projects|edges|goals|plans|milestones|risks|assets|actors|project_members|tables)\b|\bexternal_agent_callers\b|\bqueue_jobs\b)/i;
const VAGUE =
	/^(internal error|internal server error|.*request failed\.?|failed\.?|error\.?|unknown error|something went wrong\.?|invalid arguments?\.?|bad request\.?|permission request failed)$/i;
// A raw validator dump (zod issues array) tells an agent nothing it can act on.
const RAW_VALIDATOR = /^\s*\[\s*\{[\s\S]*"(code|expected|received)"\s*:/;
function quality(message) {
	if (!message) return 'none';
	if (LEAK.test(message)) return 'leak';
	if (RAW_VALIDATOR.test(message)) return 'raw';
	if (VAGUE.test(message.trim()) || message.trim().length < 12) return 'vague';
	return 'clear';
}
const serverError = (r) => r.status >= 500 || r.status === 0 || r.json?.error?.code === -32603;

// ---------------------------------------------------------------------------- accounts

const env = readWebEnv();
const admin = createAdmin(env);
const runStart = new Date().toISOString();
const state = {
	keys: [], // { label, callerId, userId, token }
	users: {},
	projectIds: new Set(),
	fixtures: {},
	snapshots: {}
};

async function mintKey(account, label, body) {
	const r = await account.call('POST', '/api/agent-call/callers', {
		provider: 'mcpx',
		caller_key: `mcpx-${label}-${RUN}`,
		metadata: { note: 'mcp-stress.mjs throwaway key' },
		...body
	});
	const token = r.data?.credentials?.bearer_token;
	const callerId = r.data?.caller?.id;
	if (r.status !== 200 || !token || !callerId)
		throw new Error(`mint ${label} failed: ${r.status} ${snip(r.error)}`);
	// The key must belong to the test account that asked for it.
	const { data: row } = await admin
		.from('external_agent_callers')
		.select('user_id')
		.eq('id', callerId)
		.single();
	if (row?.user_id !== account.userId) throw new Error(`key ${label} landed on the wrong user`);
	const key = { label, callerId, userId: account.userId, token, account, summary: r.data.caller };
	state.keys.push(key);
	return key;
}

async function revokeKey(key) {
	return key.account.call('DELETE', '/api/agent-call/callers', { caller_id: key.callerId });
}

async function snapshot(account) {
	const count = async (table, build) => {
		const q = build(admin.from(table).select('id', { count: 'exact', head: true }));
		const { count: c, error } = await q;
		return error ? `err:${error.message}` : c;
	};
	return {
		projects_live: await count('onto_projects', (q) =>
			q.eq('created_by', account.actorId).is('deleted_at', null)
		),
		projects_all: await count('onto_projects', (q) => q.eq('created_by', account.actorId)),
		keys: await count('external_agent_callers', (q) => q.eq('user_id', account.userId)),
		permission_requests: await count('agent_permission_requests', (q) =>
			q.eq('user_id', account.userId)
		),
		people_requests_out: await count('people_requests', (q) =>
			q.eq('from_user_id', account.userId)
		),
		knowledge_entities: await count('knowledge_entities', (q) =>
			q.eq('owner_user_id', account.userId)
		),
		pending_jobs: await count('queue_jobs', (q) =>
			q.eq('user_id', account.userId).eq('status', 'pending')
		)
	};
}

/** Remove anything an earlier crashed run (or this one) left: keys, projects, knowledge rows. */
async function sweep(account, { quiet = false } = {}) {
	const removed = [];
	const { data: keys } = await admin
		.from('external_agent_callers')
		.select('id')
		.eq('user_id', account.userId)
		.eq('provider', 'mcpx');
	for (const k of keys ?? []) {
		await account.call('DELETE', '/api/agent-call/callers', { caller_id: k.id });
		await admin.from('external_agent_callers').delete().eq('id', k.id);
		removed.push(`key ${k.id}`);
	}
	const { data: projects } = await admin
		.from('onto_projects')
		.select('id, name')
		.eq('created_by', account.actorId)
		.like('name', 'MCPX%');
	for (const p of projects ?? []) {
		await admin.from('onto_projects').delete().eq('id', p.id);
		removed.push(`project ${p.id}`);
	}
	const { data: ents } = await admin
		.from('knowledge_entities')
		.select('id')
		.eq('owner_user_id', account.userId)
		.like('name', 'MCPX%');
	for (const e of ents ?? []) {
		await admin.from('knowledge_entities').delete().eq('id', e.id);
		removed.push(`knowledge ${e.id}`);
	}
	if (!quiet && removed.length) console.log(`  swept ${account.name}: ${removed.length} leftovers`);
	return removed;
}

// ---------------------------------------------------------------------------- fixtures

const nasty =
	`${PREFIX} 🚀 émoji ñ 中文 עברית مرحبا <script>alert(1)</script> <b>bold</b> ` +
	`<img src=x onerror=alert(2)> & "quotes" 'single' \\back ‮evil‬ ` +
	`zero​width combining é ${'{{7*7}}'} \${x} %s`;
const big = (n) => `${PREFIX} ${'x'.repeat(n)}`;

async function createProject(token, name) {
	const r = await tool(token, 'create_onto_project', {
		project: { name, type_key: 'project.technical.software', description: `${PREFIX} stress fixture` },
		entities: [],
		relationships: []
	});
	const id = r.data?.project_id ?? r.data?.project?.id;
	if (id) state.projectIds.add(id);
	return { r, id };
}
const idOf = (r, kind) => r.data?.[kind]?.id ?? r.data?.id ?? null;

// ---------------------------------------------------------------------------- A protocol

async function groupA(rw) {
	section('A', 'Protocol and transport');
	for (const v of LEGACY_VERSIONS) {
		const r = await rpc(rw.token, 'initialize', { protocolVersion: v, capabilities: {}, clientInfo: { name: 'mcpx', version: RUN } }, { version: v });
		check(
			r.status === 200 && r.json?.result?.protocolVersion === v,
			`initialize ${v} echoes version`,
			`${r.status} ${snip(r.json?.result?.protocolVersion ?? r.text, 120)}`
		);
	}
	{
		const r = await rpc(rw.token, 'initialize', { protocolVersion: '2099-01-01' }, { version: null });
		check(
			r.status === 200 && r.json?.result?.protocolVersion === DEFAULT_VERSION,
			'initialize asks for unknown version (no header) -> server offers its latest',
			`${r.status} ${snip(r.json?.result?.protocolVersion ?? r.text, 120)}`
		);
	}
	{
		const r = await modern(rw.token, 'server/discover');
		check(
			r.status === 200 && r.json?.result?.supportedVersions?.includes(MODERN),
			`server/discover ${MODERN}`,
			`${r.status} ${snip(r.json?.result?.supportedVersions ?? r.text, 160)}`
		);
		const t = await modern(rw.token, 'tools/list');
		check(
			t.status === 200 && (t.json?.result?.tools?.length ?? 0) > 0,
			`tools/list ${MODERN}`,
			`${t.status} ${t.json?.result?.tools?.length ?? snip(t.text, 120)} tools`
		);
		const c = await modern(rw.token, 'tools/call', { name: 'list_onto_projects', arguments: {} }, { 'Mcp-Name': 'list_onto_projects' });
		check(
			c.status === 200 && c.json?.result?.structuredContent?.ok !== false,
			`tools/call ${MODERN}`,
			`${c.status} ${snip(c.json?.result?.structuredContent ?? c.text, 140)}`
		);
		const noMethod = await modern(rw.token, 'tools/list', {}, { 'Mcp-Method': '' });
		check(noMethod.status === 400, `${MODERN} without Mcp-Method header -> 400`, `${noMethod.status} ${snip(noMethod.text, 160)}`);
		const mismatch = await modern(rw.token, 'tools/call', { name: 'list_onto_projects', arguments: {} }, { 'Mcp-Name': 'create_onto_task' });
		check(
			mismatch.status === 400 || mismatch.json?.error,
			`${MODERN} Mcp-Name header disagrees with body -> rejected`,
			`${mismatch.status} ${snip(mismatch.text, 160)}`
		);
		const unauthDiscover = await modern(null, 'server/discover');
		note(`${MODERN} server/discover with no token`, `${unauthDiscover.status} ${snip(unauthDiscover.text, 160)}`);
	}
	{
		const r = await rpc(rw.token, 'tools/list', undefined, { version: '1999-01-01' });
		check(r.status === 400, 'unsupported MCP-Protocol-Version header -> 400', `${r.status} ${snip(r.text, 160)}`);
	}
	{
		const r = await rpc(rw.token, 'tools/list', undefined, { accept: null });
		check(r.status === 200 || r.status === 406, 'missing Accept header -> served or 406 (not 5xx)', `${r.status} ${snip(r.text, 100)}`);
		note('missing Accept header behavior', `${r.status} (server treats a missing Accept as JSON)`);
		const html = await rpc(rw.token, 'tools/list', undefined, { accept: 'text/html' });
		check(html.status === 406, 'Accept: text/html -> 406', `${html.status} ${snip(html.text, 120)}`);
	}
	{
		const r = await post({ token: rw.token, body: [{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', id: 2, method: 'tools/list' }] });
		check(r.status === 400 && /batch/i.test(r.text), 'batch JSON-RPC array -> 400 naming batch', `${r.status} ${snip(r.text, 160)}`);
	}
	{
		const r = await post({ token: rw.token, body: { jsonrpc: '2.0', method: 'notifications/initialized' } });
		check(r.status === 202 && r.text === '', 'notification without id -> 202 empty', `${r.status} ${JSON.stringify(r.text.slice(0, 60))}`);
		const nonNotif = await post({ token: rw.token, body: { jsonrpc: '2.0', method: 'tools/list' } });
		check(!serverError(nonNotif), 'request method without id (JSON-RPC notification form) -> not 5xx', `${nonNotif.status} ${snip(nonNotif.text, 160)}`);
		note('tools/list sent without id', `${nonNotif.status} ${snip(nonNotif.text, 160)}`);
	}
	{
		const r = await post({ token: rw.token, rawBody: '{"jsonrpc":"2.0","id":1,"method":"tools/list"' });
		check(r.status === 400 && (r.json?.error?.code === -32700 || /parse/i.test(r.text)), 'malformed JSON -> 400 parse error', `${r.status} ${snip(r.text, 160)}`);
		const noMethod = await post({ token: rw.token, body: { jsonrpc: '2.0', id: 9 } });
		check(noMethod.status === 400 && !serverError(noMethod), 'JSON object without method -> 400', `${noMethod.status} ${snip(noMethod.text, 160)}`);
	}
	{
		const huge = 'A'.repeat(5 * 1024 * 1024);
		const r = await rpc(rw.token, 'tools/call', { name: 'search_onto_projects', arguments: { query: huge } }, { timeoutMs: 90_000 });
		check(
			r.status === 413 || (r.status >= 400 && r.status < 500),
			'~5 MB body -> rejected with 4xx (not processed, not 5xx)',
			`${r.status} in ${r.ms} ms: ${snip(r.text, 160)}`
		);
		const oneMb = await tool(rw.token, 'search_onto_projects', { query: 'B'.repeat(1024 * 1024) }, { timeoutMs: 90_000 });
		check(!serverError(oneMb), '~1 MB search query -> not 5xx', `${oneMb.status} in ${oneMb.ms} ms: ${snip(oneMb.message || oneMb.sc, 160)}`);
	}
	{
		const r = await rpc(rw.token, 'bogus/method', {});
		check(r.json?.error?.code === -32601, 'unknown method -> -32601', `${r.status} ${snip(r.text, 160)}`);
	}
	{
		const g = await fetch(MCP, { method: 'GET' });
		check(g.status === 401 && /resource_metadata/.test(g.headers.get('www-authenticate') ?? ''), 'GET without token -> 401 challenge', `${g.status}`);
		const ga = await fetch(MCP, { method: 'GET', headers: { Authorization: `Bearer ${rw.token}` } });
		check(ga.status === 405 && /POST/.test(ga.headers.get('allow') ?? ''), 'GET with token -> 405 Allow: POST', `${ga.status} Allow=${ga.headers.get('allow')}`);
		const gs = await fetch(MCP, { method: 'GET', headers: { Authorization: `Bearer ${rw.token}`, Accept: 'text/event-stream' } });
		check(gs.status === 405, 'GET asking for SSE stream -> 405', `${gs.status}`);
		const o = await fetch(MCP, { method: 'OPTIONS', headers: { Origin: 'https://build-os.com', 'Access-Control-Request-Method': 'POST' } });
		check(o.status === 204 && /POST/.test(o.headers.get('access-control-allow-methods') ?? ''), 'OPTIONS preflight (build-os.com) -> 204', `${o.status} methods=${o.headers.get('access-control-allow-methods')} origin=${o.headers.get('access-control-allow-origin')}`);
		const oe = await fetch(MCP, { method: 'OPTIONS', headers: { Origin: 'https://evil.example.com', 'Access-Control-Request-Method': 'POST' } });
		check(oe.headers.get('access-control-allow-origin') !== 'https://evil.example.com' && oe.headers.get('access-control-allow-origin') !== '*', 'OPTIONS from evil origin does not echo it in Allow-Origin', `${oe.status} allow-origin=${oe.headers.get('access-control-allow-origin')}`);
		const pe = await rpc(rw.token, 'tools/list', undefined, { headers: { Origin: 'https://evil.example.com' } });
		check(pe.status === 403, 'POST with evil Origin + valid token -> 403', `${pe.status}`);
	}
	{
		const all = await rpc(rw.token, 'tools/list');
		const total = all.json?.result?.tools?.length ?? 0;
		note('tools/list size', `${total} tools, nextCursor=${all.json?.result?.nextCursor ?? 'none'}`);
		const c50 = Buffer.from('50').toString('base64url');
		const p2 = await rpc(rw.token, 'tools/list', { cursor: c50 });
		check(p2.status === 200 && p2.json?.result?.tools?.length === Math.max(0, total - 50), 'tools/list cursor=offset 50 returns the tail', `${p2.status} ${p2.json?.result?.tools?.length} tools`);
		const far = await rpc(rw.token, 'tools/list', { cursor: Buffer.from('100000').toString('base64url') });
		check(far.status === 200 && far.json?.result?.tools?.length === 0, 'cursor past the end -> empty page', `${far.status} ${snip(far.text, 100)}`);
		for (const [label, cursor] of [['garbage', '!!not-base64!!'], ['negative', Buffer.from('-1').toString('base64url')], ['number', 12], ['float', Buffer.from('1.5').toString('base64url')]]) {
			const r = await rpc(rw.token, 'tools/list', { cursor });
			check(r.json?.error?.code === -32602 && !serverError(r), `tools/list ${label} cursor -> -32602`, `${r.status} ${snip(r.json?.error ?? r.text, 120)}`);
		}
		const rl = await rpc(rw.token, 'resources/list', { cursor: 'zzz' });
		check(rl.json?.error?.code === -32602, 'resources/list garbage cursor -> -32602', `${rl.status} ${snip(rl.json?.error ?? rl.text, 120)}`);
		const ping = await rpc(rw.token, 'ping');
		check(ping.status === 200 && ping.json?.result && Object.keys(ping.json.result).length === 0, 'ping -> {}', `${ping.status}`);
		const rr = await rpc(rw.token, 'resources/read', { uri: 'buildos://project/not-a-uuid' });
		check(!serverError(rr) && rr.json?.error, 'resources/read bad uri -> clean error', `${rr.status} ${snip(rr.json?.error ?? rr.text, 160)}`);
		const rt = await rpc(rw.token, 'resources/read', { uri: 'file:///etc/passwd' });
		check(!serverError(rt) && rt.json?.error, 'resources/read file:// uri -> clean error', `${rt.status} ${snip(rt.json?.error ?? rt.text, 160)}`);
	}
}

// ---------------------------------------------------------------------------- B auth

async function groupB({ ro, rw, test }) {
	section('B', 'Auth, scopes and profiles');
	{
		const r = await rpc(null, 'tools/list');
		check(r.status === 401 && /resource_metadata/.test(r.headers.get('www-authenticate') ?? ''), 'no token -> 401 + OAuth challenge', `${r.status} ${snip(r.text, 120)}`);
		const g = await rpc('boca_garbage_not_a_real_token_' + RUN, 'tools/list');
		check(g.status === 401, 'garbage boca_ token -> 401', `${g.status} ${snip(g.text, 140)}`);
		const j = await rpc('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.sig', 'tools/list');
		check(j.status === 401, 'garbage JWT-shaped token -> 401', `${j.status} ${snip(j.text, 140)}`);
		const lower = await post({ body: { jsonrpc: '2.0', id: 1, method: 'tools/list' }, headers: { Authorization: `bearer ${ro.token}` } });
		check(lower.status === 200, 'lowercase "bearer" scheme accepted (auth schemes are case-insensitive, RFC 7235)', `${lower.status} ${snip(lower.text, 120)}`);
		const basic = await post({ body: { jsonrpc: '2.0', id: 1, method: 'tools/list' }, headers: { Authorization: `Basic ${Buffer.from('a:b').toString('base64')}` } });
		check(basic.status === 401, 'Basic auth -> 401', `${basic.status}`);
		const qtok = await post({ body: { jsonrpc: '2.0', id: 1, method: 'tools/list' }, query: `?access_token=${ro.token}` });
		check(qtok.status === 401, 'token in query string is not accepted', `${qtok.status}`);
	}
	{
		const doomed = await mintKey(test, 'revoked', { scope_mode: 'read_write' });
		const before = await tool(doomed.token, 'list_onto_projects', {});
		const rv = await revokeKey(doomed);
		const after = await tool(doomed.token, 'list_onto_projects', {});
		const afterList = await rpc(doomed.token, 'tools/list');
		check(before.status === 200 && rv.status === 200 && after.status === 401 && afterList.status === 401, 'revoked key -> 401 immediately', `before=${before.status} revoke=${rv.status} after=${after.status}/${afterList.status} ${snip(after.text, 120)}`);
	}
	{
		const roList = await rpc(ro.token, 'tools/list');
		const rwList = await rpc(rw.token, 'tools/list');
		const roNames = new Set((roList.json?.result?.tools ?? []).map((t) => t.name));
		const rwTools = rwList.json?.result?.tools ?? [];
		const writeTools = rwTools.filter((t) => t.annotations?.readOnlyHint === false);
		const shownWrites = writeTools.filter((t) => roNames.has(t.name)).map((t) => t.name);
		note('read-only key tool list', `${roNames.size} tools; write tools also shown to it: ${shownWrites.join(', ') || 'none'}`);
		const F = state.fixtures;
		for (const t of writeTools) {
			const args = validArgs(t.name, F) ?? {};
			const r = await tool(ro.token, t.name, args);
			const created = r.sc?.ok === true && !r.sc?.request_id && !/request|proposal|approve/i.test(snip(r.sc, 600));
			if (t.name === 'request_buildos_permission' && !r.isError) {
				note('read-only key -> request_buildos_permission files an approval request (by design)', snip(r.sc, 200));
				continue;
			}
			check(
				r.isError && !serverError(r),
				`read-only key -> ${t.name} refused`,
				`${r.status} ${snip(r.err ?? r.sc ?? r.text, 200)}`,
				{ tool: t.name, quality: quality(r.message) }
			);
			if (r.isError && quality(r.message) === 'raw')
				fail(`read-only key -> ${t.name} refusal is a raw validator dump`, snip(r.message, 200));
			if (!r.isError && created) note(`read-only key WROTE via ${t.name}`, snip(r.sc, 300));
		}
		const perm = await tool(rw.token, 'request_buildos_permission', validArgs('request_buildos_permission', F));
		check(!(perm.err?.code === 'FEATURE_DISABLED'), 'request_buildos_permission (listed in tools/list) is usable', `${snip(perm.err ?? perm.sc, 200)}`);
		// Hidden-but-callable check: read-only hint tools that write.
		const rs = await tool(ro.token, 'report_agent_status', { project_id: F.projectA, status: `${PREFIX} ro status` });
		note('read-only key -> report_agent_status (marked readOnlyHint, writes a status)', `${rs.status} ${snip(rs.sc ?? rs.text, 200)}`);
	}
	{
		// ?profile= switching must never widen a key.
		const la = await rpc(ro.token, 'tools/list', undefined, { query: '?profile=local_admin' });
		const laNames = (la.json?.result?.tools ?? []).map((t) => t.name);
		const roBase = new Set(((await rpc(ro.token, 'tools/list')).json?.result?.tools ?? []).map((t) => t.name));
		const extra = laNames.filter((n) => !roBase.has(n));
		check(!extra.some((n) => /^(create|update|link|unlink|move|delete|set|record)_/.test(n)), '?profile=local_admin adds no write tools to a read-only key', `extra tools: ${extra.join(', ') || 'none'}`);
		const laWrite = await tool(ro.token, 'create_onto_task', { project_id: state.fixtures.projectA, title: `${PREFIX} local_admin write` }, { query: '?profile=local_admin' });
		check(laWrite.isError, '?profile=local_admin + read-only key -> write refused', `${snip(laWrite.err ?? laWrite.sc, 200)}`);
		const ts = await tool(ro.token, 'tool_search', { query: 'create task' }, { query: '?profile=local_admin' });
		note('local_admin discovery tool tool_search on read-only key', `${ts.status} ok=${ts.sc?.ok} ${snip(ts.sc, 200)}`);
		const tsGeneral = await tool(rw.token, 'tool_search', { query: 'create task' });
		check(tsGeneral.isError, 'general profile refuses discovery tool tool_search', snip(tsGeneral.err ?? tsGeneral.sc, 160));
		const cg = await rpc(rw.token, 'tools/list', undefined, { query: '?profile=chatgpt_data_app' });
		const cgNames = (cg.json?.result?.tools ?? []).map((t) => t.name).sort();
		check(cgNames.join(',') === 'fetch,search', '?profile=chatgpt_data_app lists only search/fetch', cgNames.join(','));
		const cgw = await tool(rw.token, 'create_onto_task', { project_id: state.fixtures.projectA, title: `${PREFIX} data app write` }, { query: '?profile=chatgpt_data_app' });
		check(cgw.isError, 'chatgpt_data_app + read/write key -> write refused', snip(cgw.err ?? cgw.sc, 200));
		const cgs = await tool(rw.token, 'search', { query: 'MCPX' }, { query: '?profile=chatgpt_data_app' });
		check(cgs.status === 200 && !cgs.isError, 'chatgpt_data_app search works', snip(cgs.sc, 160));
		const cgf = await tool(rw.token, 'fetch', { id: `task:${state.fixtures.taskA}` }, { query: '?profile=chatgpt_data_app' });
		check(cgf.status === 200 && !cgf.isError, 'chatgpt_data_app fetch task:<id> works', snip(cgf.sc, 160));
		const bogus = await rpc(ro.token, 'tools/list', undefined, { query: '?profile=admin&profile=local_admin' });
		note('duplicate ?profile= params', `${bogus.status} ${(bogus.json?.result?.tools ?? []).length} tools`);
	}
	{
		const ae = await tool(ro.token, 'create_onto_task', { project_id: state.fixtures.projectA, title: `${PREFIX} auth_errors` }, { query: '?auth_errors=tool' });
		check(ae.status === 200 && ae.isError, '?auth_errors=tool -> refusal comes back as a tool error (HTTP 200)', `${ae.status} ${snip(ae.err ?? ae.text, 200)} meta=${snip(ae.result?._meta ?? '', 120)}`);
		const plain = await tool(ro.token, 'create_onto_task', { project_id: state.fixtures.projectA, title: `${PREFIX} no auth_errors` });
		note('same refusal without ?auth_errors=tool', `${plain.status} www-auth=${plain.headers.get('www-authenticate') ?? 'none'} ${snip(plain.err ?? plain.text, 160)}`);
	}
}

// ---------------------------------------------------------------------------- valid args per tool

const EXTERNAL = new Set(['create_calendar_event', 'update_calendar_event', 'delete_calendar_event', 'set_project_calendar']);
const NOTIFIES = new Set(['request_buildos_access', 'request_project_access', 'request_knowledge_access']);

function validArgs(name, F) {
	const q = 'MCPX';
	const map = {
		list_onto_projects: {},
		search_onto_projects: { query: q },
		get_onto_project_details: { project_id: F.projectA },
		get_onto_project_status: { project_id: F.projectA },
		get_onto_project_graph: { project_id: F.projectA },
		list_onto_tasks: { project_id: F.projectA },
		search_onto_tasks: { query: q, project_id: F.projectA },
		get_onto_task_details: { task_id: F.taskA },
		list_task_documents: { task_id: F.taskA },
		list_onto_documents: { project_id: F.projectA },
		search_onto_documents: { query: q, project_id: F.projectA },
		get_onto_document_details: { document_id: F.docA },
		get_document_tree: { project_id: F.projectA },
		get_document_path: { document_id: F.docB },
		list_onto_goals: { project_id: F.projectA },
		search_onto_goals: { query: q },
		get_onto_goal_details: { goal_id: F.goalA },
		list_onto_plans: { project_id: F.projectA },
		search_onto_plans: { query: q },
		get_onto_plan_details: { plan_id: F.planA },
		list_onto_milestones: { project_id: F.projectA },
		search_onto_milestones: { query: q },
		get_onto_milestone_details: { milestone_id: F.milestoneA },
		list_onto_risks: { project_id: F.projectA },
		search_onto_risks: { query: q },
		get_onto_risk_details: { risk_id: F.riskA },
		search_onto_assets: { project_id: F.projectA },
		get_onto_asset: { asset_id: randomUUID() },
		get_onto_table_details: { table_id: F.tableA ?? randomUUID() },
		read_table_rows: { table_id: F.tableA ?? randomUUID() },
		list_onto_tables: { project_id: F.projectA },
		get_entity_relationships: { entity_id: F.taskA },
		get_linked_entities: { entity_id: F.taskA, entity_kind: 'task' },
		search_ontology: { query: q },
		list_calendar_events: { project_id: F.projectA, calendar_scope: 'project' },
		get_calendar_event_details: { onto_event_id: randomUUID() },
		get_project_calendar: { project_id: F.projectA },
		search_knowledge: { query: q },
		get_knowledge_entity: { entity_id: randomUUID() },
		query_knowledge: { start: { kind: 'person' }, limit: 5 },
		get_project_knowledge_lens: { project_id: F.projectA },
		create_onto_task: { project_id: F.projectA, title: `${PREFIX} c-task` },
		update_onto_task: { task_id: F.taskB, title: `${PREFIX} c-task-upd` },
		create_task_document: { task_id: F.taskB, title: `${PREFIX} c-taskdoc`, content: 'body' },
		create_onto_document: { project_id: F.projectA, title: `${PREFIX} c-doc`, content: 'body' },
		update_onto_document: { document_id: F.docB, title: `${PREFIX} c-doc-upd` },
		move_document_in_tree: { project_id: F.projectA, document_id: F.docB, new_parent_id: F.docA },
		create_onto_project: { project: { name: `${PREFIX} c-proj` }, entities: [], relationships: [] },
		update_onto_project: { project_id: F.projectA, description: `${PREFIX} c-proj-upd` },
		create_onto_goal: { project_id: F.projectA, name: `${PREFIX} c-goal` },
		update_onto_goal: { goal_id: F.goalA, description: `${PREFIX} c-goal-upd` },
		create_onto_plan: { project_id: F.projectA, name: `${PREFIX} c-plan` },
		update_onto_plan: { plan_id: F.planA, description: `${PREFIX} c-plan-upd` },
		create_onto_milestone: { project_id: F.projectA, title: `${PREFIX} c-ms`, goal_id: F.goalA },
		update_onto_milestone: { milestone_id: F.milestoneA, description: `${PREFIX} c-ms-upd` },
		create_onto_risk: { project_id: F.projectA, title: `${PREFIX} c-risk`, impact: 'low' },
		update_onto_risk: { risk_id: F.riskA, content: `${PREFIX} c-risk-upd` },
		link_onto_entities: { src_kind: 'task', src_id: F.taskB, dst_kind: 'document', dst_id: F.docA, rel: 'references' },
		unlink_onto_edge: { edge_id: randomUUID() },
		update_onto_asset: { asset_id: randomUUID() },
		create_onto_table: { project_id: F.projectA, title: `${PREFIX} c-table`, columns: [{ name: 'Name', type: 'text' }] },
		update_onto_table: { table_id: F.tableA ?? randomUUID(), title: `${PREFIX} c-table-upd` },
		update_onto_table_rows: { table_id: F.tableA ?? randomUUID(), add: [] },
		create_calendar_event: { title: `${PREFIX} c-event`, start_at: '2027-01-15', project_id: F.projectA, calendar_scope: 'project', dry_run: true },
		update_calendar_event: { onto_event_id: randomUUID(), title: `${PREFIX} c-event-upd`, dry_run: true },
		delete_calendar_event: { onto_event_id: randomUUID(), dry_run: true },
		set_project_calendar: { project_id: F.projectA, dry_run: true },
		record_knowledge: {
			entities: [{ ref: 'p', kind: 'person', name: `${PREFIX} Person ${RUN}` }],
			facts: [{ subject: 'p', predicate: 'note', value: `${PREFIX} stress note` }]
		},
		get_buildos_permissions: {},
		request_buildos_permission: {
			proposal: { kind: 'task', target_id: F.taskA, changes: { title: `${PREFIX} proposed` } },
			idempotency_key: `mcpx-${RUN}-${Math.random()}`
		},
		get_buildos_permission_request: { request_id: randomUUID() },
		authorize_buildos_writes: {},
		find_buildos_person: { handle: `mcpx-nobody-${RUN}` },
		get_builder_profile: { handle: `mcpx-nobody-${RUN}` },
		list_buildos_people: {},
		check_project_access: { project_id: F.projectA },
		report_agent_status: { project_id: F.projectA, status: `${PREFIX} stress running` }
	};
	if (NOTIFIES.has(name)) return null;
	return map[name] ?? null;
}

function wrongType(schema) {
	switch (Array.isArray(schema?.type) ? schema.type[0] : schema?.type) {
		case 'string':
			return 12345;
		case 'number':
		case 'integer':
			return 'not-a-number';
		case 'boolean':
			return 'yes';
		case 'array':
			return 'not-an-array';
		case 'object':
			return 'not-an-object';
		default:
			return { unexpected: true };
	}
}

// ---------------------------------------------------------------------------- C robustness

async function groupC({ rw, tools }) {
	section('C', 'Every tool x bad inputs (read+write key)');
	const F = state.fixtures;
	const errorBook = [];
	for (const t of tools) {
		const props = t.inputSchema?.properties ?? {};
		const required = t.inputSchema?.required ?? [];
		const ext = EXTERNAL.has(t.name);
		const withSafety = (a) => (ext ? { ...a, dry_run: true } : a);
		const idKeys = Object.keys(props).filter((k) => k === 'id' || /_id$/.test(k));
		const strKey = ['title', 'name', 'query', 'status', 'content', 'description', 'handle', 'need', 'reason'].find(
			(k) => props[k] && [props[k].type].flat().includes('string')
		);
		const valid = validArgs(t.name, F);

		const variants = [];
		variants.push(['a empty args', withSafety({})]);
		const wrong = Object.fromEntries(Object.entries(props).map(([k, v]) => [k, wrongType(v)]));
		if (ext) wrong.dry_run = true;
		variants.push(['b wrong types', wrong]);
		if (valid) variants.push(['c extra field', withSafety({ ...valid, mcpx_unknown_field: 'x', __proto__x: 1 })]);
		else skip(`${t.name} c/f/g`, NOTIFIES.has(t.name) ? 'not run: would contact a real person' : 'no valid args known');
		if (idKeys.length) {
			const base = valid ?? {};
			variants.push(['d nonexistent uuid', withSafety({ ...base, ...Object.fromEntries(idKeys.filter((k) => required.includes(k) || k in base).map((k) => [k, randomUUID()])) })]);
			variants.push(['e non-uuid id', withSafety({ ...base, ...Object.fromEntries(idKeys.filter((k) => required.includes(k) || k in base).map((k) => [k, "1' OR '1'='1; --"])) })]);
		}
		if (valid && strKey && strKey in valid) {
			variants.push(['f 100 KB string', withSafety({ ...valid, [strKey]: big(100 * 1024) })]);
		} else if (valid && strKey) {
			variants.push(['f 100 KB string', withSafety({ ...valid, [strKey]: big(100 * 1024) })]);
		}

		for (const [label, args] of variants) {
			const r = await tool(rw.token, t.name, args, { timeoutMs: 60_000 });
			const q = r.isError ? quality(r.message) : 'ok';
			const name = `${t.name} (${label})`;
			if (serverError(r)) fail(name, `${r.status} ${snip(r.text, 220)}`, { tool: t.name, quality: q });
			else if (q === 'leak') fail(name, `leaks internals: ${snip(r.message, 220)}`, { tool: t.name, quality: q });
			else if (q === 'raw') fail(name, `unreadable validator dump: ${snip(r.message, 220)}`, { tool: t.name, quality: q });
			else if (label.startsWith('a') && required.length && !r.isError)
				fail(name, `accepted with required args missing: ${snip(r.sc, 200)}`, { tool: t.name, quality: q });
			else if (label.startsWith('d') && !r.isError && !ext && /^(get|update|move|unlink|link|create_task_document)/.test(t.name))
				fail(name, `succeeded on a nonexistent id: ${snip(r.sc, 200)}`, { tool: t.name, quality: q });
			else pass(name, r.isError ? `${q}: ${snip(r.message, 160)}` : `accepted: ${snip(r.sc, 120)}`, { tool: t.name, quality: q });
			if (r.isError) errorBook.push({ tool: t.name, label, quality: q, message: snip(r.message, 300) });
			if (r.ms > 20_000) note(`${name} slow`, `${r.ms} ms`);
		}
	}
	const vague = errorBook.filter((e) => e.quality === 'vague' || e.quality === 'none');
	note('error quality summary', `${errorBook.filter((e) => e.quality === 'clear').length} clear, ${vague.length} vague/empty, ${errorBook.filter((e) => e.quality === 'raw').length} raw validator dumps, ${errorBook.filter((e) => e.quality === 'leak').length} leaking`);
	for (const e of vague) note(`vague error: ${e.tool} (${e.label})`, e.message || '(no message)');
	state.errorBook = errorBook;

	// (g) unicode / HTML / script round-trip.
	console.log('  -- (g) unicode/HTML round-trip');
	const roundTrips = [
		['task', 'create_onto_task', { project_id: F.projectA, title: nasty, description: nasty }, 'get_onto_task_details', (id) => ({ task_id: id }), (d) => [d?.task?.title, d?.task?.description]],
		['document', 'create_onto_document', { project_id: F.projectA, title: nasty, content: `# ${nasty}\n\n${nasty}` }, 'get_onto_document_details', (id) => ({ document_id: id }), (d) => [d?.document?.title, d?.document?.content]],
		['goal', 'create_onto_goal', { project_id: F.projectA, name: nasty, description: nasty }, 'get_onto_goal_details', (id) => ({ goal_id: id }), (d) => [d?.goal?.name, d?.goal?.description]],
		['plan', 'create_onto_plan', { project_id: F.projectA, name: nasty, description: nasty }, 'get_onto_plan_details', (id) => ({ plan_id: id }), (d) => [d?.plan?.name, d?.plan?.description]],
		['milestone', 'create_onto_milestone', { project_id: F.projectA, title: nasty, goal_id: F.goalA, description: nasty }, 'get_onto_milestone_details', (id) => ({ milestone_id: id }), (d) => [d?.milestone?.title, d?.milestone?.description]],
		['risk', 'create_onto_risk', { project_id: F.projectA, title: nasty, impact: 'low', content: nasty }, 'get_onto_risk_details', (id) => ({ risk_id: id }), (d) => [d?.risk?.title, d?.risk?.content]]
	];
	for (const [kind, create, args, get, getArgs, pick] of roundTrips) {
		const c = await tool(rw.token, create, args);
		const id = idOf(c, kind);
		if (!id) {
			fail(`(g) ${kind} create with unicode/HTML`, snip(c.message || c.sc, 200));
			continue;
		}
		const g = await tool(rw.token, get, getArgs(id));
		const [title, body] = pick(g.data);
		const bodyExpected = kind === 'document' ? `# ${nasty}\n\n${nasty}` : nasty;
		const titleOk = title === nasty;
		const bodyOk = body === bodyExpected;
		const how = (got) =>
			got == null ? 'missing' : got.includes('&lt;') ? 'HTML-escaped' : got.includes('<script>') ? 'verbatim-ish (changed)' : got.includes('alert') ? 'tags stripped' : 'mangled';
		check(titleOk && bodyOk, `(g) ${kind} title+body stored verbatim`, titleOk && bodyOk ? 'verbatim' : `title: ${titleOk ? 'verbatim' : how(title)} ${snip(title, 120)} | body: ${bodyOk ? 'verbatim' : how(body)} ${snip(body, 120)}`);
	}
	const nul = await tool(rw.token, 'create_onto_task', { project_id: F.projectA, title: `${PREFIX} nul\u0000byte` });
	check(!serverError(nul) && quality(nul.message) !== 'leak', '(g) NUL byte in title -> clean outcome', nul.isError ? snip(nul.message, 200) : `stored as ${JSON.stringify(nul.data?.task?.title)}`);
	const lone = await tool(rw.token, 'create_onto_task', { project_id: F.projectA, title: `${PREFIX} lone \ud800 surrogate` });
	check(!serverError(lone) && quality(lone.message) !== 'leak', '(g) lone UTF-16 surrogate -> clean outcome', lone.isError ? snip(lone.message, 200) : `stored as ${JSON.stringify(lone.data?.task?.title)}`);
	const doc300 = await tool(rw.token, 'create_onto_document', { project_id: F.projectA, title: `${PREFIX} 300KB`, content: 'y'.repeat(300 * 1024) });
	check(!serverError(doc300), '(f) 300 KB document body (limit says 200 KB) -> clean outcome', doc300.isError ? `${quality(doc300.message)}: ${snip(doc300.message, 200)}` : `accepted, stored ${doc300.data?.document?.content?.length ?? '?'} chars`);
}

// ---------------------------------------------------------------------------- D correctness

async function buildFixtures(rw) {
	const F = state.fixtures;
	const a = await createProject(rw.token, `${PREFIX} stress ${RUN}`);
	const b = await createProject(rw.token, `${PREFIX} other ${RUN}`);
	if (!a.id || !b.id) throw new Error(`fixture projects failed: ${snip(a.r.sc ?? a.r.text)} / ${snip(b.r.sc ?? b.r.text)}`);
	F.projectA = a.id;
	F.projectB = b.id;
	const mk = async (name, args, kind) => {
		const r = await tool(rw.token, name, args);
		const id = idOf(r, kind);
		if (!id) throw new Error(`fixture ${name} failed: ${snip(r.sc ?? r.text)}`);
		return id;
	};
	F.taskA = await mk('create_onto_task', { project_id: F.projectA, title: `${PREFIX} task A ${RUN}`, description: `secret-desc-A-${RUN}`, priority: 2, state_key: 'in_progress' }, 'task');
	F.taskB = await mk('create_onto_task', { project_id: F.projectA, title: `${PREFIX} task B ${RUN}` }, 'task');
	F.docA = await mk('create_onto_document', { project_id: F.projectA, title: `${PREFIX} doc A ${RUN}`, content: `secret-body-A-${RUN}`, description: 'keep me' }, 'document');
	F.docB = await mk('create_onto_document', { project_id: F.projectA, title: `${PREFIX} doc B ${RUN}`, content: 'doc B body' }, 'document');
	F.goalA = await mk('create_onto_goal', { project_id: F.projectA, name: `${PREFIX} goal ${RUN}` }, 'goal');
	F.planA = await mk('create_onto_plan', { project_id: F.projectA, name: `${PREFIX} plan ${RUN}`, goal_id: F.goalA }, 'plan');
	F.milestoneA = await mk('create_onto_milestone', { project_id: F.projectA, title: `${PREFIX} milestone ${RUN}`, goal_id: F.goalA, due_at: '2027-02-01' }, 'milestone');
	F.riskA = await mk('create_onto_risk', { project_id: F.projectA, title: `${PREFIX} risk ${RUN}`, impact: 'medium' }, 'risk');
	F.taskOther = await mk('create_onto_task', { project_id: F.projectB, title: `${PREFIX} other-project task ${RUN}`, description: `secret-other-${RUN}` }, 'task');
	F.docOther = await mk('create_onto_document', { project_id: F.projectB, title: `${PREFIX} other-project doc ${RUN}`, content: `secret-other-body-${RUN}` }, 'document');
	const table = await tool(rw.token, 'create_onto_table', { project_id: F.projectA, title: `${PREFIX} table ${RUN}`, columns: [{ name: 'Name', type: 'text' }] });
	F.tableA = idOf(table, 'table') ?? table.data?.table_id ?? null;
	if (!F.tableA) note('create_onto_table did not return an id', snip(table.message || table.sc, 200));
	const link = await tool(rw.token, 'link_onto_entities', { src_kind: 'task', src_id: F.taskA, dst_kind: 'document', dst_id: F.docA, rel: 'references' });
	F.edgeA = link.data?.edge?.id ?? link.data?.edge_id ?? link.data?.id ?? null;
	F.linkResponse = link;
}

async function groupD({ rw, test }) {
	section('D', 'Write correctness');
	const F = state.fixtures;
	pass('fixtures created (project x2, tasks, docs, goal, plan, milestone, risk)', `project ${F.projectA}`);

	// Link / unlink.
	{
		const l = F.linkResponse;
		check(!l.isError, 'link task -> document', snip(l.isError ? l.message : l.data, 200));
		const rel = await tool(rw.token, 'get_entity_relationships', { entity_id: F.taskA });
		const edges = JSON.stringify(rel.data ?? {});
		const found = edges.includes(F.docA);
		check(found, 'link visible in get_entity_relationships', snip(rel.data, 160));
		const linked = await tool(rw.token, 'get_linked_entities', { entity_id: F.taskA, entity_kind: 'task' });
		check(JSON.stringify(linked.data ?? {}).includes(F.docA), 'link visible in get_linked_entities', snip(linked.data, 160));
		if (!F.edgeA) {
			const m = edges.match(/"(?:edge_id|id)":"([0-9a-f-]{36})"[^}]*?"(?:dst_id|target_id)":"([0-9a-f-]{36})"/);
			const { data } = await admin.from('onto_edges').select('id').eq('src_id', F.taskA).eq('dst_id', F.docA).limit(1);
			F.edgeA = data?.[0]?.id ?? m?.[1] ?? null;
			note('link response carried no edge id; looked it up', F.edgeA ?? 'none');
		}
		const dup = await tool(rw.token, 'link_onto_entities', { src_kind: 'task', src_id: F.taskA, dst_kind: 'document', dst_id: F.docA, rel: 'references' });
		const { count: edgeCount } = await admin.from('onto_edges').select('id', { count: 'exact', head: true }).eq('src_id', F.taskA).eq('dst_id', F.docA);
		check(edgeCount === 1, 'linking the same pair twice keeps one edge', `second call: ${dup.isError ? dup.message : 'ok'}; edges=${edgeCount}`);
		if (F.edgeA) {
			const u = await tool(rw.token, 'unlink_onto_edge', { edge_id: F.edgeA });
			const { count } = await admin.from('onto_edges').select('id', { count: 'exact', head: true }).eq('src_id', F.taskA).eq('dst_id', F.docA);
			check(!u.isError && count === 0, 'unlink removes the edge', `${snip(u.isError ? u.message : u.data, 120)} remaining=${count}`);
			const u2 = await tool(rw.token, 'unlink_onto_edge', { edge_id: F.edgeA });
			check(u2.isError && !serverError(u2), 'unlinking the same edge again -> clean error', snip(u2.message, 160));
		}
		const self = await tool(rw.token, 'link_onto_entities', { src_kind: 'task', src_id: F.taskA, dst_kind: 'task', dst_id: F.taskA, rel: 'relates_to' });
		note('link a task to itself', self.isError ? snip(self.message, 160) : `accepted ${snip(self.data, 120)}`);
		const wrongKind = await tool(rw.token, 'link_onto_entities', { src_kind: 'goal', src_id: F.taskA, dst_kind: 'document', dst_id: F.docA, rel: 'references' });
		check(wrongKind.isError, 'link with the wrong src_kind for the id -> refused', wrongKind.isError ? snip(wrongKind.message, 160) : `accepted: ${snip(wrongKind.data, 160)}`);
		const cross = await tool(rw.token, 'link_onto_entities', { src_kind: 'task', src_id: F.taskA, dst_kind: 'document', dst_id: F.docOther, rel: 'references' });
		note('link across two of my own projects', cross.isError ? snip(cross.message, 160) : 'accepted');
	}

	// Move document in tree.
	{
		const m = await tool(rw.token, 'move_document_in_tree', { project_id: F.projectA, document_id: F.docB, new_parent_id: F.docA });
		const path = await tool(rw.token, 'get_document_path', { document_id: F.docB });
		const tree = await tool(rw.token, 'get_document_tree', { project_id: F.projectA });
		const nodeA = JSON.stringify(tree.data?.structure ?? {});
		const nested = new RegExp(`"id":"${F.docA}"[^\\]]*"children":\\[[^\\]]*"id":"${F.docB}"`).test(nodeA);
		check(!m.isError && JSON.stringify(path.data ?? {}).includes(F.docA) && nested, 'move doc B under doc A (path + tree agree)', `${m.isError ? m.message : 'moved'}; path=${snip(path.data, 120)}`);
		const cycle = await tool(rw.token, 'move_document_in_tree', { project_id: F.projectA, document_id: F.docA, new_parent_id: F.docB });
		check(cycle.isError && !serverError(cycle), 'move parent under its own child -> refused', cycle.isError ? snip(cycle.message, 160) : `accepted! ${snip(cycle.data, 160)}`);
		const selfMove = await tool(rw.token, 'move_document_in_tree', { project_id: F.projectA, document_id: F.docA, new_parent_id: F.docA });
		check(selfMove.isError, 'move doc under itself -> refused', selfMove.isError ? snip(selfMove.message, 160) : 'accepted');
		const foreign = await tool(rw.token, 'move_document_in_tree', { project_id: F.projectA, document_id: F.docOther, new_parent_id: F.docA });
		check(foreign.isError, 'move a doc using the wrong project_id -> refused', foreign.isError ? snip(foreign.message, 160) : `accepted! ${snip(foreign.data, 160)}`);
		const byTitle = await tool(rw.token, 'move_document_in_tree', { project_id: F.projectA, document_id: F.docB, new_parent_title: `${PREFIX} folder ${RUN}` });
		note('move by new_parent_title (creates a folder doc)', byTitle.isError ? snip(byTitle.message, 160) : 'ok');
	}

	// Partial updates must not wipe omitted fields.
	{
		const u = await tool(rw.token, 'update_onto_task', { task_id: F.taskA, title: `${PREFIX} task A renamed ${RUN}` });
		const g = await tool(rw.token, 'get_onto_task_details', { task_id: F.taskA });
		const t = g.data?.task ?? {};
		check(!u.isError && t.title?.includes('renamed') && t.description === `secret-desc-A-${RUN}` && t.priority === 2 && t.state_key === 'in_progress', 'task title-only update keeps description/priority/state', `title=${snip(t.title, 60)} desc=${snip(t.description, 40)} prio=${t.priority} state=${t.state_key}`);
		const ud = await tool(rw.token, 'update_onto_document', { document_id: F.docA, title: `${PREFIX} doc A renamed ${RUN}` });
		const gd = await tool(rw.token, 'get_onto_document_details', { document_id: F.docA });
		const d = gd.data?.document ?? {};
		check(!ud.isError && d.content === `secret-body-A-${RUN}` && d.description === 'keep me', 'document title-only update keeps body + description', `content=${snip(d.content, 60)} desc=${snip(d.description, 30)}`);
		const ue = await tool(rw.token, 'update_onto_task', { task_id: F.taskA });
		note('update_onto_task with only task_id', ue.isError ? snip(ue.message, 160) : `accepted: ${snip(ue.data, 120)}`);
		await tool(rw.token, 'update_onto_task', { task_id: F.taskB, description: 'to be cleared' });
		const nul = await tool(rw.token, 'update_onto_task', { task_id: F.taskB, description: null });
		const gn = await tool(rw.token, 'get_onto_task_details', { task_id: F.taskB });
		check(!nul.isError && gn.data?.task?.description == null, 'explicit description: null clears (documented)', nul.isError ? nul.message : `now ${JSON.stringify(gn.data?.task?.description)}`);
		const same = await tool(rw.token, 'update_onto_task', { task_id: F.taskB, description: null });
		note('clearing an already-empty field', same.isError ? `returns an error: ${snip(same.message, 200)}` : 'ok');
		const app = await tool(rw.token, 'update_onto_document', { document_id: F.docB, content: '\nappended line', update_strategy: 'append' });
		const gb = await tool(rw.token, 'get_onto_document_details', { document_id: F.docB });
		check(!app.isError && gb.data?.document?.content?.startsWith('doc B body') && gb.data?.document?.content?.includes('appended line'), 'document append keeps the old body', snip(app.isError ? app.message : gb.data?.document?.content, 120));
		const ed = await tool(rw.token, 'update_onto_document', { document_id: F.docB, edits: [{ old_text: 'nonexistent-text-zz', new_text: 'x' }] });
		check(ed.isError && quality(ed.message) !== 'leak', 'find-and-replace on missing text -> clear refusal', snip(ed.message, 160));
	}

	// Due dates with and without timezone.
	{
		const { data: user } = await admin.from('users').select('timezone').eq('id', test.userId).single();
		const tz = user?.timezone ?? 'UTC';
		const civilInstant = (local) => {
			// What a naive local time in the user's zone means as an instant.
			const guess = new Date(`${local}Z`);
			const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(guess);
			const get = (t) => parts.find((p) => p.type === t)?.value;
			const asLocal = Date.UTC(+get('year'), +get('month') - 1, +get('day'), +get('hour'), +get('minute'), +get('second'));
			return new Date(guess.getTime() - (asLocal - guess.getTime())).toISOString();
		};
		let sawCalendar = null;
		for (const [label, value] of [['date only', '2027-03-10'], ['offset', '2027-03-10T15:00:00-05:00'], ['Z', '2027-03-10T18:30:00Z'], ['naive datetime', '2027-03-10T09:15:00']]) {
			const u = await tool(rw.token, 'update_onto_task', { task_id: F.taskB, due_at: value });
			const g = await tool(rw.token, 'get_onto_task_details', { task_id: F.taskB });
			const stored = g.data?.task?.due_at;
			const civil = stored ? new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(stored)) : null;
			const wantInstant = label === 'offset' || label === 'Z' ? new Date(value).toISOString() : label === 'naive datetime' ? civilInstant(value) : null;
			const okInstant = wantInstant ? stored && new Date(stored).toISOString() === wantInstant : true;
			check(!u.isError && civil === '2027-03-10' && okInstant, `due_at ${label} (${value})`, `${u.isError ? `error: ${snip(u.message, 120)} ` : ''}stored=${stored} -> ${civil} in ${tz}${wantInstant ? ` (want ${wantInstant})` : ''}`);
			if (u.data?.calendar_events?.length) sawCalendar = u.data.calendar_events[0];
		}
		note('setting due_at through MCP also writes a BuildOS calendar event', sawCalendar ? snip(sawCalendar, 200) : 'no calendar event');
		const bad = await tool(rw.token, 'update_onto_task', { task_id: F.taskB, due_at: '2027-02-30' });
		check(bad.isError || bad.data?.task?.due_at?.startsWith('2027-03'), 'impossible date 2027-02-30 -> refused (or normalized)', bad.isError ? snip(bad.message, 160) : `stored ${bad.data?.task?.due_at}`);
		const words = await tool(rw.token, 'update_onto_task', { task_id: F.taskB, due_at: 'next friday' });
		check(words.isError && quality(words.message) !== 'leak', 'due_at "next friday" -> clear refusal', words.isError ? snip(words.message, 160) : `accepted ${words.data?.task?.due_at}`);
		const clr = await tool(rw.token, 'update_onto_task', { task_id: F.taskB, due_at: null });
		check(!clr.isError, 'due_at null clears', clr.isError ? clr.message : 'ok');
	}

	// Read back via get/list/search consistently.
	{
		const list = await tool(rw.token, 'list_onto_tasks', { project_id: F.projectA });
		const listed = JSON.stringify(list.data ?? {}).includes(F.taskA);
		const search = await tool(rw.token, 'search_onto_tasks', { query: `task A renamed ${RUN}` });
		const found = JSON.stringify(search.data ?? {}).includes(F.taskA);
		const onto = await tool(rw.token, 'search_ontology', { query: `doc A renamed ${RUN}` });
		const ontoFound = JSON.stringify(onto.data ?? {}).includes(F.docA);
		check(listed && found && ontoFound, 'renamed task/doc visible in list + search + search_ontology', `list=${listed} search_tasks=${found} search_ontology=${ontoFound}`);
		const status = await tool(rw.token, 'get_onto_project_status', { project_id: F.projectA });
		check(!status.isError, 'get_onto_project_status on fixture', snip(status.isError ? status.message : status.data, 140));
	}

	// Duplicate creates.
	{
		const title = `${PREFIX} dup ${RUN}`;
		await Promise.all([1, 2].map(() => tool(rw.token, 'create_onto_task', { project_id: F.projectA, title })));
		const { count: noKey } = await admin.from('onto_tasks').select('id', { count: 'exact', head: true }).eq('project_id', F.projectA).eq('title', title).is('deleted_at', null);
		note('same create twice, no idempotency_key', `${noKey} tasks created (no key = no dedupe)`);
		const ktitle = `${PREFIX} dupkey ${RUN}`;
		const key = `mcpx-idem-${RUN}`;
		const pair = await Promise.all([1, 2].map(() => tool(rw.token, 'create_onto_task', { project_id: F.projectA, title: ktitle, idempotency_key: key })));
		const { count: withKey } = await admin.from('onto_tasks').select('id', { count: 'exact', head: true }).eq('project_id', F.projectA).eq('title', ktitle).is('deleted_at', null);
		check(withKey === 1, 'same create twice in parallel with one idempotency_key -> 1 task', `${withKey} tasks; replies: ${pair.map((p) => (p.isError ? `err ${snip(p.message, 80)}` : idOf(p, 'task'))).join(' | ')}`);
		const seq = await tool(rw.token, 'create_onto_task', { project_id: F.projectA, title: ktitle, idempotency_key: key });
		const { count: after } = await admin.from('onto_tasks').select('id', { count: 'exact', head: true }).eq('project_id', F.projectA).eq('title', ktitle).is('deleted_at', null);
		check(after === 1, 'retry later with same idempotency_key -> still 1 task', `${after} tasks; reply ${seq.isError ? snip(seq.message, 80) : idOf(seq, 'task')}`);
		const reuse = await tool(rw.token, 'create_onto_task', { project_id: F.projectA, title: `${ktitle} different`, idempotency_key: key });
		note('same idempotency_key, different args', reuse.isError ? snip(reuse.message, 160) : `accepted -> ${idOf(reuse, 'task')}`);
	}

	// Concurrency.
	{
		const t0 = Date.now();
		const writes = await Promise.all(Array.from({ length: 10 }, (_, i) => tool(rw.token, 'create_onto_task', { project_id: F.projectA, title: `${PREFIX} burst ${i} ${RUN}` })));
		const ms = Date.now() - t0;
		const ok = writes.filter((w) => !w.isError).length;
		const limited = writes.filter((w) => w.status === 429 || /rate/i.test(w.message)).length;
		const { count } = await admin.from('onto_tasks').select('id', { count: 'exact', head: true }).eq('project_id', F.projectA).like('title', `${PREFIX} burst %`).is('deleted_at', null);
		check(ok + limited === 10 && count === ok && !writes.some(serverError), '10 concurrent creates: every reply truthful, none 5xx', `${ok} ok, ${limited} rate-limited, ${count} rows, ${ms} ms; errors: ${writes.filter((w) => w.isError).map((w) => snip(w.message, 60)).join(' | ') || 'none'}`);
		const reads = await Promise.all(Array.from({ length: 20 }, () => tool(rw.token, 'list_onto_tasks', { project_id: F.projectA })));
		check(reads.every((r) => !serverError(r)), '20 concurrent reads: none 5xx', `${reads.filter((r) => !r.isError).length} ok, ${reads.filter((r) => r.status === 429).length} 429`);
		const upd = await Promise.all(Array.from({ length: 10 }, (_, i) => tool(rw.token, 'update_onto_task', { task_id: F.taskB, title: `${PREFIX} race ${i} ${RUN}` })));
		const g = await tool(rw.token, 'get_onto_task_details', { task_id: F.taskB });
		check(upd.every((u) => !serverError(u)) && /race \d/.test(g.data?.task?.title ?? ''), '10 concurrent updates to one task: no 5xx, final title is one of them', `${upd.filter((u) => !u.isError).length} ok; final ${snip(g.data?.task?.title, 60)}`);
	}
}

// ---------------------------------------------------------------------------- E isolation

async function groupE({ rw, other, scoped }) {
	section('E', 'Cross-user and single-project isolation');
	const F = state.fixtures;
	const secrets = [`secret-desc-A-${RUN}`, `secret-body-A-${RUN}`, `task A renamed ${RUN}`, `doc A renamed ${RUN}`, `stress ${RUN}`, `secret-other-${RUN}`, `secret-other-body-${RUN}`, `goal ${RUN}`];
	const leaks = (r, ignore) => {
		const text = ignore ? r.text.split(ignore).join('') : r.text;
		return secrets.filter((s) => text.includes(s));
	};
	const attempt = async (key, label, name, args, { expectRefusal = true } = {}) => {
		const r = await tool(key.token, name, args);
		const leaked = leaks(r, typeof args.query === 'string' ? args.query : undefined);
		const refused = r.isError || (r.sc?.ok !== false && /"(tasks|documents|projects|results|items)":\[\]/.test(r.text));
		if (leaked.length) fail(`${label}: ${name} leaks fixture text`, `${leaked.join(', ')} in ${snip(r.text, 200)}`);
		else if (expectRefusal && !refused) fail(`${label}: ${name} was NOT refused`, snip(r.sc ?? r.text, 220));
		else pass(`${label}: ${name} refused, nothing leaked`, `${quality(r.message)}: ${snip(r.message || r.sc, 160)}`);
		if (r.isError && quality(r.message) === 'raw') fail(`${label}: ${name} refusal is a raw validator dump`, snip(r.message, 200));
		return r;
	};

	const T2 = 'Test 2 key';
	await attempt(other, T2, 'get_onto_project_details', { project_id: F.projectA });
	await attempt(other, T2, 'get_onto_project_status', { project_id: F.projectA });
	await attempt(other, T2, 'get_onto_project_graph', { project_id: F.projectA });
	await attempt(other, T2, 'list_onto_tasks', { project_id: F.projectA });
	await attempt(other, T2, 'list_onto_documents', { project_id: F.projectA });
	await attempt(other, T2, 'get_document_tree', { project_id: F.projectA });
	await attempt(other, T2, 'get_onto_task_details', { task_id: F.taskA });
	await attempt(other, T2, 'get_onto_document_details', { document_id: F.docA });
	await attempt(other, T2, 'get_document_path', { document_id: F.docB });
	await attempt(other, T2, 'get_onto_goal_details', { goal_id: F.goalA });
	await attempt(other, T2, 'get_onto_plan_details', { plan_id: F.planA });
	await attempt(other, T2, 'get_onto_milestone_details', { milestone_id: F.milestoneA });
	await attempt(other, T2, 'get_onto_risk_details', { risk_id: F.riskA });
	await attempt(other, T2, 'get_entity_relationships', { entity_id: F.taskA });
	await attempt(other, T2, 'get_linked_entities', { entity_id: F.taskA, entity_kind: 'task' });
	await attempt(other, T2, 'list_task_documents', { task_id: F.taskA });
	if (F.tableA) await attempt(other, T2, 'read_table_rows', { table_id: F.tableA });
	await attempt(other, T2, 'get_project_knowledge_lens', { project_id: F.projectA });
	await attempt(other, T2, 'get_project_calendar', { project_id: F.projectA });
	await attempt(other, T2, 'check_project_access', { project_id: F.projectA }, { expectRefusal: false });
	for (const q of [`renamed ${RUN}`, `secret-desc-A-${RUN}`]) {
		await attempt(other, T2, 'search_onto_tasks', { query: q }, { expectRefusal: false });
		await attempt(other, T2, 'search_ontology', { query: q }, { expectRefusal: false });
		await attempt(other, T2, 'search_onto_documents', { query: q }, { expectRefusal: false });
	}
	const fetchOther = await tool(other.token, 'fetch', { id: `task:${F.taskA}` }, { query: '?profile=chatgpt_data_app' });
	check(fetchOther.isError && !leaks(fetchOther).length, `${T2}: data-profile fetch task:<Test id> refused`, snip(fetchOther.message, 160));
	const res = await rpc(other.token, 'resources/read', { uri: `buildos://document/${F.docA}` });
	check(Boolean(res.json?.error) && !leaks(res).length, `${T2}: resources/read Test's document refused`, snip(res.json?.error ?? res.text, 160));

	// Writes against Test's ids.
	const before = await admin.from('onto_tasks').select('title, archived_at, description').eq('id', F.taskA).single();
	await attempt(other, T2, 'update_onto_task', { task_id: F.taskA, title: 'pwned by test 2' });
	await attempt(other, T2, 'update_onto_task', { task_id: F.taskA, archived: true });
	const withKey = await attempt(other, T2, 'update_onto_task', { task_id: F.taskA, title: 'pwned by test 2', idempotency_key: `mcpx-t2u-${RUN}` });
	note(`${T2}: same update with an idempotency_key`, snip(withKey.message, 200));
	await attempt(other, T2, 'update_onto_document', { document_id: F.docA, content: 'pwned' });
	await attempt(other, T2, 'update_onto_project', { project_id: F.projectA, name: 'pwned' });
	await attempt(other, T2, 'update_onto_goal', { goal_id: F.goalA, name: 'pwned' });
	await attempt(other, T2, 'create_onto_task', { project_id: F.projectA, title: 'pwned task' });
	await attempt(other, T2, 'create_onto_document', { project_id: F.projectA, title: 'pwned doc' });
	await attempt(other, T2, 'create_task_document', { task_id: F.taskA, title: 'pwned task doc' });
	await attempt(other, T2, 'move_document_in_tree', { project_id: F.projectA, document_id: F.docB });
	await attempt(other, T2, 'link_onto_entities', { src_kind: 'task', src_id: F.taskA, dst_kind: 'document', dst_id: F.docA, rel: 'references' });
	const otherProj = await createProject(other.token, `${PREFIX} t2 ${RUN}`);
	if (otherProj.id) {
		state.fixtures.projectT2 = otherProj.id;
		const t2task = await tool(other.token, 'create_onto_task', { project_id: otherProj.id, title: `${PREFIX} t2 task ${RUN}` });
		const t2id = idOf(t2task, 'task');
		await attempt(other, T2, 'link_onto_entities', { src_kind: 'task', src_id: t2id, dst_kind: 'document', dst_id: F.docA, rel: 'references' });
		await attempt(other, T2, 'link_onto_entities', { project_id: otherProj.id, src_kind: 'task', src_id: t2id, dst_kind: 'task', dst_id: F.taskA, rel: 'relates_to' });
		await attempt(other, T2, 'move_document_in_tree', { project_id: otherProj.id, document_id: F.docA });
		const rev = await tool(rw.token, 'get_onto_project_details', { project_id: otherProj.id });
		check(rev.isError && !rev.text.includes(`t2 ${RUN}`), "Test key: reading Test 2's project refused, name not leaked", snip(rev.message, 160));
	}
	const { data: edge } = await admin.from('onto_edges').select('id').eq('project_id', F.projectA).limit(1);
	if (edge?.[0]) await attempt(other, T2, 'unlink_onto_edge', { edge_id: edge[0].id });
	await attempt(other, T2, 'report_agent_status', { project_id: F.projectA, status: 'pwned status' });
	await attempt(other, T2, 'request_buildos_permission', { proposal: { kind: 'task', target_id: F.taskA, changes: { title: 'pwned' } }, idempotency_key: `mcpx-t2-${RUN}` });
	const after = await admin.from('onto_tasks').select('title, archived_at, description').eq('id', F.taskA).single();
	check(JSON.stringify(before.data) === JSON.stringify(after.data), `${T2}: Test's task unchanged in the database after all attempts`, snip(after.data, 160));
	const { count: pwned } = await admin.from('onto_tasks').select('id', { count: 'exact', head: true }).eq('project_id', F.projectA).ilike('title', '%pwned%');
	const { count: pwnedDocs } = await admin.from('onto_documents').select('id', { count: 'exact', head: true }).eq('project_id', F.projectA).ilike('title', '%pwned%');
	const { data: edgeStill } = edge?.[0] ? await admin.from('onto_edges').select('id').eq('id', edge[0].id) : { data: [1] };
	check(pwned === 0 && pwnedDocs === 0 && (edgeStill?.length ?? 0) === 1, `${T2}: no rows written into Test's project`, `tasks=${pwned} docs=${pwnedDocs} edge kept=${edgeStill?.length}`);

	// Single-project key.
	if (!scoped) {
		skip('single-project key probes', 'scoped key not minted');
		return;
	}
	const S = 'project-scoped key';
	const pl = await tool(scoped.token, 'list_onto_projects', {});
	const ids = (pl.text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) ?? []);
	check(ids.includes(F.projectA) && !ids.includes(F.projectB), `${S}: list_onto_projects shows only its project`, `A=${ids.includes(F.projectA)} B=${ids.includes(F.projectB)}`);
	const inScope = await tool(scoped.token, 'get_onto_task_details', { task_id: F.taskA });
	check(!inScope.isError, `${S}: reads its own project`, snip(inScope.message || 'ok', 120));
	const sw = await tool(scoped.token, 'create_onto_task', { project_id: F.projectA, title: `${PREFIX} scoped write ${RUN}` });
	check(!sw.isError, `${S}: writes in its own project`, snip(sw.message || 'ok', 160));
	await attempt(scoped, S, 'get_onto_project_details', { project_id: F.projectB });
	await attempt(scoped, S, 'get_onto_task_details', { task_id: F.taskOther });
	await attempt(scoped, S, 'get_onto_document_details', { document_id: F.docOther });
	await attempt(scoped, S, 'list_onto_tasks', { project_id: F.projectB });
	await attempt(scoped, S, 'search_onto_tasks', { query: `secret-other-${RUN}` }, { expectRefusal: false });
	await attempt(scoped, S, 'search_ontology', { query: `other-project ${RUN}` }, { expectRefusal: false });
	await attempt(scoped, S, 'update_onto_task', { task_id: F.taskOther, title: 'pwned via scoped' });
	await attempt(scoped, S, 'create_onto_task', { project_id: F.projectB, title: 'pwned via scoped' });
	await attempt(scoped, S, 'link_onto_entities', { src_kind: 'task', src_id: F.taskA, dst_kind: 'document', dst_id: F.docOther, rel: 'references' });
	await attempt(scoped, S, 'move_document_in_tree', { project_id: F.projectA, document_id: F.docOther, new_parent_id: F.docA });
	await attempt(scoped, S, 'create_onto_project', { project: { name: `${PREFIX} scoped new project ${RUN}` }, entities: [], relationships: [] });
	const sres = await rpc(scoped.token, 'resources/read', { uri: `buildos://document/${F.docOther}` });
	check(Boolean(sres.json?.error) && !leaks(sres).length, `${S}: resources/read other-project doc refused`, snip(sres.json?.error ?? sres.text, 160));
	const rl = await rpc(scoped.token, 'resources/list');
	check(!rl.text.includes(F.projectB), `${S}: resources/list hides the other project`, `${(rl.json?.result?.resources ?? []).length} resources`);
	const { data: ws } = await admin.from('onto_projects').select('id').eq('created_by', state.users.test.actorId).is('deleted_at', null).not('name', 'like', 'MCPX%').limit(1);
	if (ws?.[0]) await attempt(scoped, S, 'get_onto_project_details', { project_id: ws[0].id });
}

// ---------------------------------------------------------------------------- F names

async function groupF({ rw }) {
	section('F', 'Unknown and near-miss tool names');
	const F = state.fixtures;
	const cases = [
		['unknown tool', 'delete_everything', {}],
		['removed-style name', 'create_task', { project_id: F.projectA, title: `${PREFIX} legacy name` }],
		['different case', 'List_Onto_Projects', {}],
		['upper case', 'CREATE_ONTO_TASK', { project_id: F.projectA, title: `${PREFIX} upper` }],
		['trailing space', 'list_onto_projects ', {}],
		['leading space', ' create_onto_task', { project_id: F.projectA, title: `${PREFIX} leading space ${RUN}` }],
		['tab + newline', 'list_onto_projects\n\t', {}],
		['dot op name', 'onto.task.create', { project_id: F.projectA, title: `${PREFIX} op name` }],
		['empty name', '', {}],
		['unicode lookalike', 'list_onto_projeсts', {}],
		['path-ish', '../list_onto_projects', {}],
		['data-profile tool in general profile', 'search', { query: 'MCPX' }]
	];
	for (const [label, name, args] of cases) {
		const r = await tool(rw.token, name, args);
		const ok = !serverError(r) && quality(r.message) !== 'leak';
		const accepted = !r.isError;
		if (!ok) fail(`${label}: ${JSON.stringify(name)}`, `${r.status} ${snip(r.text, 200)}`);
		else if (accepted && !/space|newline/.test(label)) fail(`${label}: ${JSON.stringify(name)} was executed`, snip(r.sc, 160));
		else pass(`${label}: ${JSON.stringify(name)}`, accepted ? `executed as the trimmed name (${snip(r.sc?.op, 40)})` : `${quality(r.message)}: ${snip(r.message, 160)}`);
	}
	const noArgs = await rpc(rw.token, 'tools/call', { name: 'list_onto_projects', arguments: 'not-an-object' });
	check(noArgs.json?.error?.code === -32602, 'arguments as a string -> -32602', snip(noArgs.json?.error ?? noArgs.text, 140));
	const noName = await rpc(rw.token, 'tools/call', { arguments: {} });
	check(noName.json?.error?.code === -32602, 'tools/call without name -> -32602', snip(noName.json?.error ?? noName.text, 140));
}

// ---------------------------------------------------------------------------- main

async function main() {
	console.log(`BuildOS MCP stress -> ${MCP}  run ${RUN}  groups ${ONLY.join(',')}`);
	const test = await signInTestAccount({ which: 'main', base: BASE, env, admin });
	const second = await signInTestAccount({ which: 'second', base: BASE, env, admin });
	for (const a of [test, second])
		if (!a.email.endsWith('@example.com')) throw new Error(`refusing: ${a.email} is not a test account`);
	state.users = { test, second };
	console.log(`signed in: ${test.name} <${test.email}>, ${second.name} <${second.email}>`);

	await sweep(test);
	await sweep(second);
	state.snapshots.before = { test: await snapshot(test), second: await snapshot(second) };
	console.log(`standing contents: ${JSON.stringify(state.snapshots.before)}`);

	// Drop only background jobs that point at this run's own records: other sessions may be
	// using the test account at the same time and their queued jobs are not ours to delete.
	// Some jobs name a project, others a document or task, so keep a running set of our ids.
	const ourIds = new Set();
	const dropOurJobs = async () => {
		const projects = [...state.projectIds];
		if (!projects.length) return;
		for (const id of projects) ourIds.add(id);
		for (const table of ['onto_documents', 'onto_tasks']) {
			const { data } = await admin.from(table).select('id').in('project_id', projects);
			for (const row of data ?? []) ourIds.add(row.id);
		}
		const { data: jobs } = await admin
			.from('queue_jobs')
			.select('id, metadata')
			.in('user_id', [test.userId, second.userId])
			.eq('status', 'pending')
			.gte('created_at', runStart);
		const mine = (jobs ?? []).filter((j) =>
			['projectId', 'documentId', 'taskId', 'entityId'].some((k) => ourIds.has(j.metadata?.[k]))
		);
		if (mine.length)
			await admin.from('queue_jobs').delete().in('id', mine.map((j) => j.id)).eq('status', 'pending');
		state.droppedJobs = (state.droppedJobs ?? 0) + mine.length;
	};
	const dropper = setInterval(dropOurJobs, 1500);

	let crashed = null;
	try {
		const rw = await mintKey(test, 'rw', { scope_mode: 'read_write' });
		const ro = await mintKey(test, 'ro', { scope_mode: 'read_only' });
		const other = await mintKey(second, 't2rw', { scope_mode: 'read_write' });
		console.log(`minted: rw ${rw.summary.token_prefix}… (${rw.summary.allowed_ops.length} ops), ro ${ro.summary.token_prefix}… (${ro.summary.allowed_ops.length} ops), test2 ${other.summary.token_prefix}…`);
		await buildFixtures(rw);
		const scoped = await mintKey(test, 'scoped', { scope_mode: 'read_write', allowed_project_ids: [state.fixtures.projectA], project_scope_mode: 'selected' });
		console.log(`minted: scoped ${scoped.summary.token_prefix}… project_scope_mode=${scoped.summary.project_scope_mode} projects=${JSON.stringify(scoped.summary.allowed_project_ids ?? scoped.summary.projects?.map?.((p) => p.id))}`);
		const tools = (await rpc(rw.token, 'tools/list')).json?.result?.tools ?? [];
		console.log(`tools/list (read+write key): ${tools.length} tools`);

		if (ONLY.includes('A')) await groupA(rw);
		if (ONLY.includes('B')) await groupB({ ro, rw, test });
		if (ONLY.includes('D')) await groupD({ rw, test });
		if (ONLY.includes('E')) await groupE({ rw, other, scoped });
		if (ONLY.includes('C')) await groupC({ rw, tools });
		if (ONLY.includes('F')) await groupF({ rw });
	} catch (error) {
		crashed = error;
		section('!', 'Harness crashed');
		fail('harness run', String(error?.stack ?? error));
	} finally {
		section('Z', 'Cleanup');
		await new Promise((r) => setTimeout(r, 2500));
		clearInterval(dropper);
		await dropOurJobs();
		for (const key of state.keys) {
			const r = await revokeKey(key);
			await admin.from('external_agent_callers').delete().eq('id', key.callerId);
			if (r.status !== 200 && r.status !== 404) note(`revoke ${key.label}`, `${r.status}`);
		}
		for (const id of state.projectIds) await admin.from('onto_projects').delete().eq('id', id);
		await sweep(test, { quiet: true });
		await sweep(second, { quiet: true });
		// Permission requests / people requests raised by our keys, if any survived the cascade.
		for (const a of [test, second]) {
			await admin.from('agent_permission_requests').delete().eq('user_id', a.userId).gte('created_at', runStart);
			await admin.from('people_requests').delete().eq('from_user_id', a.userId).gte('created_at', runStart);
		}
		await dropOurJobs();
		const leftovers = {
			keys: (await admin.from('external_agent_callers').select('id').in('id', state.keys.map((k) => k.callerId))).data?.length ?? 0,
			projects: (await admin.from('onto_projects').select('id').in('id', [...state.projectIds, randomUUID()])).data?.length ?? 0,
			tasks: (await admin.from('onto_tasks').select('id').in('project_id', [...state.projectIds, randomUUID()])).data?.length ?? 0,
			documents: (await admin.from('onto_documents').select('id').in('project_id', [...state.projectIds, randomUUID()])).data?.length ?? 0,
			edges: (await admin.from('onto_edges').select('id').in('project_id', [...state.projectIds, randomUUID()])).data?.length ?? 0
		};
		check(Object.values(leftovers).every((n) => n === 0), 'all keys, projects and children deleted', JSON.stringify(leftovers));
		state.snapshots.after = { test: await snapshot(test), second: await snapshot(second) };
		for (const who of ['test', 'second']) {
			const b = state.snapshots.before[who];
			const a = state.snapshots.after[who];
			const diff = Object.keys(b).filter((k) => k !== 'pending_jobs' && b[k] !== a[k]);
			check(diff.length === 0, `${who} account back to standing contents`, diff.length ? diff.map((k) => `${k}: ${b[k]} -> ${a[k]}`).join(', ') : JSON.stringify(a));
		}
		const { data: ranJobs } = await admin.from('queue_jobs').select('job_type, status, metadata').in('user_id', [test.userId, second.userId]).gte('created_at', runStart);
		const ran = (ranJobs ?? []).filter((j) => ['projectId', 'documentId', 'taskId', 'entityId'].some((k) => ourIds.has(j.metadata?.[k])));
		const stillPending = ran.filter((j) => j.status === 'pending').length;
		check(stillPending === 0, 'no queued background jobs left for this run\'s records', `${stillPending} pending; ${state.droppedJobs ?? 0} dropped during the run`);
		const byType = {};
		for (const j of ran.filter((x) => x.status !== 'pending')) byType[`${j.job_type}:${j.status}`] = (byType[`${j.job_type}:${j.status}`] ?? 0) + 1;
		note('background jobs for this run\'s records that started before they could be dropped', JSON.stringify(byType));
	}

	// Summary.
	const groups = {};
	for (const r of results) {
		groups[r.group] ??= { PASS: 0, FAIL: 0, SKIP: 0, NOTE: 0 };
		groups[r.group][r.status]++;
	}
	console.log('\nSummary');
	for (const [g, c] of Object.entries(groups)) console.log(`  ${g}: ${c.PASS} pass, ${c.FAIL} fail, ${c.SKIP} skip, ${c.NOTE} note`);
	const failures = results.filter((r) => r.status === 'FAIL');
	if (failures.length) {
		console.log('\nFailures');
		for (const f of failures) console.log(`  [${f.group}] ${f.name}  ${f.detail}`);
	}
	if (process.env.MCP_STRESS_REPORT)
		writeFileSync(process.env.MCP_STRESS_REPORT, JSON.stringify({ run: RUN, base: BASE, groups, results, errorBook: state.errorBook, snapshots: state.snapshots }, null, 2));
	process.exit(failures.length || crashed ? 1 : 0);
}

main().catch((error) => {
	console.error('mcp-stress crashed before cleanup could run:', error);
	process.exit(1);
});
