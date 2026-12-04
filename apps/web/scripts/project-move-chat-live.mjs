// apps/web/scripts/project-move-chat-live.mjs
//
// "Move this folder into that project", end to end through a real chat turn (session
// 73d19f44, 2026-12-03). PAID: one chat turn on the deployed chat worker (a few cents).
// Run only with the owner's OK for that run (AGENTS.md).
//
//   node apps/web/scripts/project-move-chat-live.mjs [--base https://build-os.com] [--keep]
//
// As the test account it builds two throwaway projects, a folder with three docs inside it in
// the first, asks chat (opened on the first project, focused on the folder) to move the folder
// and its docs into the second, then watches the turn: which tools ran, whether a move card
// came back, what it said. Then it clicks the card the way the browser does, checks every doc
// moved with the folder, clicks Undo, checks they came back, and deletes everything it made.

import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { projectMoveDigest } from '@buildos/shared-agent-ops/chat-cards/proposal-card';
import {
	createAdmin,
	dropQueuedJobs,
	readWebEnv,
	signInTestAccount
} from './lib/test-accounts.mjs';

const env = readWebEnv();
const args = process.argv.slice(2);
const base = args.includes('--base') ? args[args.indexOf('--base') + 1] : 'https://build-os.com';
const keep = args.includes('--keep');
const admin = createAdmin(env);
const PREFIX = 'PMOVE · ';
const TURN_TIMEOUT_MS = 330_000;

let failures = 0;
function check(label, ok, detail) {
	console.log(
		`${ok ? '✓' : '✗'} ${label}${ok || detail === undefined ? '' : `  ${JSON.stringify(detail).slice(0, 800)}`}`
	);
	if (!ok) failures++;
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const elapsed = (start) => `${((Date.now() - start) / 1000).toFixed(1)}s`;

const startedAt = new Date().toISOString();
const user = await signInTestAccount({ which: 'main', base, env, admin });
console.log(`signed in as ${user.name} at ${base}`);
const sessions = [];

// Chats are deleted the way the person deletes them (the turn's control rows refuse a
// service-role delete), signed in as the test account itself.
const asUser = createClient(env.PUBLIC_SUPABASE_URL, env.PUBLIC_SUPABASE_ANON_KEY, {
	auth: { persistSession: false }
});
{
	const { error } = await asUser.auth.signInWithPassword({
		email: user.email,
		password: env.AGENTIC_TEST_USER_PASSWORD
	});
	if (error) throw new Error(`sign in for cleanup: ${error.message}`);
}

async function sweep() {
	const { data: old } = await admin
		.from('chat_sessions')
		.select('id')
		.eq('user_id', user.userId)
		.like('title', `${PREFIX}%`);
	const ids = [...new Set([...(old ?? []).map((row) => row.id), ...sessions])];
	for (const id of ids) {
		const { error } = await asUser.rpc('delete_my_chat_session', { p_session_id: id });
		if (error) console.log(`could not delete chat ${id}: ${error.message}`);
	}
	await admin
		.from('onto_projects')
		.delete()
		.like('name', `${PREFIX}%`)
		.eq('created_by', user.actorId);
}
await sweep();

// ---------------------------------------------------------------------------
// Fixture: two projects, a folder with three docs inside it.

async function makeProject(name) {
	const { data, error } = await admin
		.from('onto_projects')
		.insert({ name, type_key: 'project.base', created_by: user.actorId })
		.select('id, name')
		.single();
	if (error) throw new Error(`project ${name}: ${error.message}`);
	await admin
		.from('onto_project_members')
		.upsert(
			[{ project_id: data.id, actor_id: user.actorId, role_key: 'owner', access: 'admin' }],
			{ onConflict: 'project_id,actor_id' }
		);
	return data;
}
const source = await makeProject(`${PREFIX}Range Club`);
const target = await makeProject(`${PREFIX}Strategy Studio`);

async function makeDoc(title, content, parentId) {
	const created = await user.call('POST', '/api/onto/documents/create', {
		project_id: source.id,
		title,
		content,
		...(parentId ? { parent_id: parentId } : {})
	});
	const id = created.data?.document?.id;
	if (!id) throw new Error(`create "${title}": ${created.status} ${created.error}`);
	return id;
}
const FOLDER_TITLE = 'Reels content (Instagram)';
const folder = await makeDoc(FOLDER_TITLE, 'Ideas for short videos.');
const children = [
	await makeDoc('Reel: sprint intervals', 'Hook, three cuts, call to action.', folder),
	await makeDoc('Reel: grip strength', 'Dead hangs and farmer carries.', folder),
	await makeDoc('Reel: range day recap', 'Footage list and captions.', folder)
];
const allDocs = [folder, ...children];
await dropQueuedJobs(admin, user.userId, startedAt);
console.log(`fixture ready: "${source.name}" holds a folder with ${children.length} docs inside`);

const docsIn = async () => {
	const { data } = await admin.from('onto_documents').select('id, project_id').in('id', allDocs);
	return Object.fromEntries((data ?? []).map((row) => [row.id, row.project_id]));
};
const treeIds = async (projectId) => {
	const { data } = await admin
		.from('onto_projects')
		.select('doc_structure')
		.eq('id', projectId)
		.single();
	const ids = [];
	const walk = (nodes) => {
		for (const node of nodes ?? []) {
			ids.push(node.id);
			walk(node.children);
		}
	};
	walk(data?.doc_structure?.root);
	return ids;
};

// ---------------------------------------------------------------------------
// One real chat turn, the way the chat window sends it.

const message = `we need to move "${FOLDER_TITLE}" and its subfolders into the "${target.name.replace(PREFIX, '')}" project`;
console.log(`\nsending: ${message}`);
const turnStart = Date.now();
const admission = await fetch(`${base}/api/agent/v2/turns`, {
	method: 'POST',
	headers: { cookie: user.cookie, 'Content-Type': 'application/json' },
	body: JSON.stringify({
		clientTurnId: randomUUID(),
		streamRunId: randomUUID(),
		sessionId: null,
		context: { type: 'project', entityId: source.id, projectId: source.id },
		message,
		attachments: [],
		projectFocus: {
			focusType: 'document',
			focusEntityId: folder,
			focusEntityName: FOLDER_TITLE,
			projectId: source.id,
			projectName: source.name
		},
		voiceNoteGroupId: null,
		preparedPromptKey: null
	})
});
const admitted = await admission.json().catch(() => null);
const handle = admitted?.data?.handle;
const turnRunId = handle?.turnRunId;
const sessionId = handle?.sessionId;
check('chat accepted the turn', admission.ok && !!turnRunId && !!sessionId, {
	status: admission.status,
	body: JSON.stringify(admitted).slice(0, 400)
});
if (!turnRunId || !sessionId) {
	// Never clean up here: a turn may have been admitted under a shape this script misread,
	// and deleting its projects mid-turn wastes the paid run. Sweep on the next run instead.
	console.log('stopping without cleanup; the next run sweeps PMOVE fixtures first');
	process.exit(1);
}
sessions.push(sessionId);
await admin.from('chat_sessions').update({ title: `${PREFIX}live move` }).eq('id', sessionId);

// Watch the turn: print each event as it lands until it finishes.
let seen = 0;
let run = null;
while (Date.now() - turnStart < TURN_TIMEOUT_MS) {
	const { data: events } = await admin
		.from('chat_turn_events')
		.select('event_type, payload, created_at')
		.eq('turn_run_id', turnRunId)
		.order('created_at', { ascending: true });
	for (const event of (events ?? []).slice(seen)) {
		const p = event.payload ?? {};
		const name = p.tool_call?.function?.name;
		if (event.event_type === 'tool_call' && name)
			console.log(`  [${elapsed(turnStart)}] tool call: ${name} ${p.tool_call.function.arguments?.slice(0, 220)}`);
		else if (event.event_type === 'tool_result')
			console.log(
				`  [${elapsed(turnStart)}] tool result: ${p.result?.tool_name ?? ''} ${JSON.stringify(p.result?.result ?? p.result?.error ?? '').slice(0, 220)}`
			);
		else if (event.event_type === 'agent_state' && p.details)
			console.log(`  [${elapsed(turnStart)}] ${p.details}`);
	}
	seen = events?.length ?? seen;
	const { data } = await admin
		.from('chat_turn_runs')
		.select('status, finished_reason, failure_code, tool_call_count, finished_at')
		.eq('id', turnRunId)
		.single();
	run = data;
	if (run?.finished_at) break;
	await sleep(1500);
}
check('turn finished', !!run?.finished_at, run);
console.log(`  turn: ${run?.status} / ${run?.finished_reason} in ${elapsed(turnStart)}`);

const { data: reply } = await admin
	.from('chat_messages')
	.select('content')
	.eq('session_id', sessionId)
	.eq('role', 'assistant')
	.order('created_at', { ascending: false })
	.limit(1)
	.maybeSingle();
console.log(`\nassistant reply:\n${reply?.content ?? '(none)'}\n`);

const { data: tools } = await admin
	.from('chat_tool_executions')
	.select('id, tool_name, success, error_message, arguments, result')
	.eq('session_id', sessionId)
	.order('created_at', { ascending: true });
console.log(`tools: ${(tools ?? []).map((t) => `${t.tool_name}${t.success ? '' : ' (failed)'}`).join(', ')}`);
check(
	'never aimed the in-project move at the other project',
	!(tools ?? []).some((t) => t.tool_name === 'move_document_in_tree')
);
const cardRow = (tools ?? []).find(
	(t) => t.tool_name === 'propose_move_to_project' && t.result?.card_rail === 'proposal_v1'
);
const cardResult = cardRow?.result;
check('a move card came back', cardResult?.status === 'proposal_ready', {
	tools: (tools ?? []).map((t) => [t.tool_name, t.result?.reason_code ?? t.error_message])
});

const { data: usage } = await admin
	.from('llm_usage_logs')
	.select('operation_type, model_used, total_cost_usd')
	.eq('turn_run_id', turnRunId);
const cost = (usage ?? []).reduce((sum, row) => sum + Number(row.total_cost_usd ?? 0), 0);
console.log(
	`model calls: ${(usage ?? []).length}, models: ${[...new Set((usage ?? []).map((u) => u.model_used))].join(', ')}, cost $${cost.toFixed(4)}`
);

// ---------------------------------------------------------------------------
// Click the card, check, Undo, check.

if (cardResult?.status === 'proposal_ready') {
	const payload = cardResult.client_action.payload;
	check('card names the folder, not each doc', payload.items.length === 1 && payload.items[0].id === folder, payload.items);
	check('card counts the 3 docs inside', payload.nested_documents === 3, payload.nested_documents);
	check('card moves from the chat project to the named one', payload.source.id === source.id && payload.target.id === target.id, { source: payload.source, target: payload.target });

	const before = await docsIn();
	check('nothing moved before the click', allDocs.every((id) => before[id] === source.id), before);

	const clicked = await user.call('POST', `/api/chat/proposal-cards/${cardResult.card_id}`, {
		choice: 'apply',
		session_id: sessionId,
		seen_digest: projectMoveDigest(payload)
	});
	check('click applied', clicked.status === 200 && clicked.data?.resolution?.outcome === 'applied', clicked);
	console.log(`  card now says: ${clicked.data?.description?.text}`);
	const after = await docsIn();
	check('folder and all 3 docs are in the target project', allDocs.every((id) => after[id] === target.id), after);
	const targetTree = await treeIds(target.id);
	const sourceTree = await treeIds(source.id);
	check('target tree holds them', allDocs.every((id) => targetTree.includes(id)), targetTree);
	check('source tree no longer does', allDocs.every((id) => !sourceTree.includes(id)), sourceTree);

	const undone = await user.call('POST', `/api/chat/proposal-cards/${cardResult.card_id}/undo`, {
		session_id: sessionId
	});
	check('Undo worked', undone.status === 200 && undone.data?.undo?.outcome === 'undone', undone);
	console.log(`  card now says: ${undone.data?.description?.text}`);
	const back = await docsIn();
	check('everything is back in the source project', allDocs.every((id) => back[id] === source.id), back);
	const backTree = await treeIds(source.id);
	check('source tree holds them again', allDocs.every((id) => backTree.includes(id)), backTree);
}

if (!keep) {
	await sweep();
	console.log('\ncleaned up');
}
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
