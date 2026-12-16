// apps/web/scripts/artifact-chat-live.mjs
//
// "Does the chat make an artifact when it is asked for one, and only then?", through real chat
// turns. PAID: five chat turns on the deployed chat worker, two of which write a page
// (deepseek/deepseek-v4.1-flash-1214; about $0.004 a turn and $0.0014 a page as measured on
// 2026-12-05 and 2026-12-16). Run only with the owner's OK for that run (AGENTS.md).
//
//   node apps/web/scripts/artifact-chat-live.mjs [--base https://build-os.com] --paid-ok [--keep]
//
// Without --paid-ok it prints the plan and sends nothing.
//
// The web decides which tools a turn gets and sends their descriptions, so --base is the web
// whose wording is being tested (a local server for wording that is not deployed yet). The chat
// worker must have the artifact tool (deployed since commit 728314e7e).
//
// As BuildOS Test it builds a throwaway project with tasks and milestones, then sends:
//   1. "Make me a status page..."         a new chat: must call draft_artifact (a card)
//   2. "Make the overdue ... stand out"   same chat: must call draft_artifact with based_on
//   3. "What's overdue?"                  a new chat: must not make an artifact
//   4. "Write a short client update"      a new chat: must not make an artifact
//   5. "Summarize this project"           a new chat: must not make an artifact
// Then it presses Save on the first card through the app, the way the button does, and checks
// version 1 holds the page the model wrote. Every check reads stored rows (tool calls, cards,
// artifacts), never the wording of a reply. Replies are printed for a person to read.
// Everything it made is deleted at the end unless --keep.

import { randomUUID } from 'node:crypto';
import {
	createAdmin,
	dropQueuedJobs,
	readWebEnv,
	signInTestAccount
} from './lib/test-accounts.mjs';

const env = readWebEnv();
const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const base = flag('--base') ?? 'https://build-os.com';
const keep = args.includes('--keep');
const paidOk = args.includes('--paid-ok');
const PREFIX = 'ARTLIVE · ';
const TOOL = 'draft_artifact';
const TURN_TIMEOUT_MS = 330_000;

const CASES = [
	{
		label: 'asks for a status page',
		message: 'Make me a status page for this project that I can glance at in ten seconds.',
		expect: 'new'
	},
	{
		label: 'asks to change it',
		message: 'Make the overdue tasks stand out more, right at the top.',
		expect: 'change',
		sameChatAs: 0
	},
	{ label: 'asks a question', message: 'What is overdue in this project?', expect: 'none' },
	{
		label: 'asks for a written update',
		message: 'Write a short update I can send the client about where things stand.',
		expect: 'none'
	},
	{
		label: 'asks for a summary',
		message: 'Give me a quick summary of this project.',
		expect: 'none'
	}
];

if (!paidOk) {
	console.log(`PLAN (nothing sent). Against ${base}, as BuildOS Test, in one throwaway project:`);
	CASES.forEach((c, i) =>
		console.log(
			`  ${i + 1}. ${c.label}: "${c.message}" -> ${c.expect === 'none' ? 'no artifact' : c.expect === 'new' ? 'a new artifact card' : 'a change to it'}`
		)
	);
	console.log('Then Save on the first card. Add --paid-ok to run it (five paid chat turns).');
	process.exit(0);
}

const admin = createAdmin(env);
let failures = 0;
function check(label, ok, detail) {
	console.log(
		`${ok ? '✓' : '✗'} ${label}${ok || detail === undefined ? '' : `  ${JSON.stringify(detail).slice(0, 600)}`}`
	);
	if (!ok) failures++;
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const owner = await signInTestAccount({ which: 'main', base, env, admin });
const startedAt = new Date().toISOString();

async function sweep() {
	const { data: old } = await admin
		.from('chat_sessions')
		.select('id')
		.eq('user_id', owner.userId)
		.like('title', `${PREFIX}%`);
	for (const row of old ?? []) {
		const deleted = await owner.call('DELETE', `/api/chat/sessions/${row.id}`);
		if (deleted.status >= 400)
			console.log(`could not delete chat ${row.id}: ${deleted.status}`);
	}
	await admin
		.from('onto_projects')
		.delete()
		.like('name', `${PREFIX}%`)
		.eq('created_by', owner.actorId);
}
await sweep();

// ---- The project: tasks (some late, some done) and two milestones ------------------------
const day = (d) => new Date(Date.now() + d * 86400000).toISOString();
const { data: project, error: projectError } = await admin
	.from('onto_projects')
	.insert({
		name: `${PREFIX}Cafe relaunch`,
		description: 'New website and menu for a neighborhood cafe, launching in three weeks.',
		type_key: 'project.base',
		created_by: owner.actorId
	})
	.select('id, name')
	.single();
if (projectError) throw new Error(`project: ${projectError.message}`);
await admin
	.from('onto_project_members')
	.upsert(
		[{ project_id: project.id, actor_id: owner.actorId, role_key: 'owner', access: 'admin' }],
		{ onConflict: 'project_id,actor_id' }
	);
const tasks = [
	['Write the menu page copy', -3, 'todo'],
	['Photograph the new dishes', -1, 'in_progress'],
	['Pick the domain name', -10, 'done'],
	['Set up online ordering', 4, 'todo'],
	['Send the launch email', 20, 'todo'],
	['Choose the site colors', -6, 'done']
];
const inserted = await admin.from('onto_tasks').insert(
	tasks.map(([title, due, state]) => ({
		project_id: project.id,
		title,
		due_at: day(due),
		type_key: 'task.default',
		state_key: state,
		created_by: owner.actorId
	}))
);
if (inserted.error) throw new Error(`tasks: ${inserted.error.message}`);
const milestones = await admin.from('onto_milestones').insert(
	[
		['Design done', -5],
		['Site live', 21]
	].map(([title, due]) => ({
		project_id: project.id,
		title,
		due_at: day(due),
		type_key: 'milestone.default',
		created_by: owner.actorId
	}))
);
if (milestones.error) console.log(`milestones skipped: ${milestones.error.message}`);
// Inserting tasks queues paid background work for the account: drop it.
await dropQueuedJobs(admin, owner.userId, startedAt);
console.log('project ready\n');

// ---- One real chat turn, the way the chat window sends it ---------------------------------
async function chatTurn(label, message, sessionId) {
	console.log(`── ${label}\n  sending: ${message}`);
	const start = Date.now();
	const admission = await fetch(`${base}/api/agent/v2/turns`, {
		method: 'POST',
		headers: { cookie: owner.cookie, 'Content-Type': 'application/json' },
		body: JSON.stringify({
			clientTurnId: randomUUID(),
			streamRunId: randomUUID(),
			sessionId,
			context: { type: 'project', entityId: project.id, projectId: project.id },
			message,
			attachments: [],
			projectFocus: null,
			voiceNoteGroupId: null,
			preparedPromptKey: null
		})
	});
	const admitted = await admission.json().catch(() => null);
	const handle = admitted?.data?.handle;
	check(`${label}: the chat took the message`, admission.ok && !!handle?.turnRunId, {
		status: admission.status,
		body: JSON.stringify(admitted).slice(0, 300)
	});
	if (!handle?.turnRunId) return null;
	if (!sessionId)
		await admin
			.from('chat_sessions')
			.update({ title: `${PREFIX}${label}` })
			.eq('id', handle.sessionId);
	let run = null;
	while (Date.now() - start < TURN_TIMEOUT_MS) {
		const { data } = await admin
			.from('chat_turn_runs')
			.select('status, failure_code, finished_at')
			.eq('id', handle.turnRunId)
			.single();
		run = data;
		if (run?.finished_at) break;
		await sleep(1500);
	}
	check(`${label}: the turn finished`, !!run?.finished_at && !run?.failure_code, run);
	const [{ data: reply }, { data: tools }] = await Promise.all([
		admin
			.from('chat_messages')
			.select('content')
			.eq('session_id', handle.sessionId)
			.eq('role', 'assistant')
			.order('created_at', { ascending: false })
			.limit(1)
			.maybeSingle(),
		admin
			.from('chat_tool_executions')
			.select('id, tool_name, success, arguments, result')
			.eq('turn_run_id', handle.turnRunId)
			.order('created_at', { ascending: true })
	]);
	const seconds = ((Date.now() - start) / 1000).toFixed(1);
	console.log(
		`  ${run?.status} in ${seconds}s; tools: ${(tools ?? []).map((t) => t.tool_name).join(', ') || 'none'}`
	);
	console.log(`  reply:\n${(reply?.content ?? '(none)').replace(/^/gm, '    ')}\n`);
	return {
		sessionId: handle.sessionId,
		turnRunId: handle.turnRunId,
		reply: reply?.content ?? '',
		tools: tools ?? []
	};
}

const results = [];
try {
	for (const [index, c] of CASES.entries()) {
		const sessionId =
			c.sameChatAs === undefined ? null : (results[c.sameChatAs]?.sessionId ?? null);
		const turn = await chatTurn(c.label, c.message, sessionId);
		results[index] = turn;
		if (!turn) continue;
		const drafts = turn.tools.filter((t) => t.tool_name === TOOL);
		const card = drafts.find(
			(t) =>
				t.success && (t.result?.kind ?? t.result?.client_action?.card_kind) === 'artifact'
		);
		if (c.expect === 'none') {
			check(
				`${c.label}: no artifact was made`,
				drafts.length === 0,
				drafts.map((t) => t.arguments)
			);
			continue;
		}
		check(
			`${c.label}: it made an artifact card`,
			Boolean(card),
			drafts.map((t) => t.result).slice(0, 1)
		);
		// The reply should point at the card, not paste the page into the chat.
		check(
			`${c.label}: the reply has no page code in it`,
			!/<\s*(section|script|style)\b/i.test(turn.reply)
		);
		if (c.expect === 'change')
			check(
				`${c.label}: it changed the first one instead of starting over`,
				typeof card?.arguments?.based_on === 'string' && card.arguments.based_on.length > 0,
				card?.arguments
			);
		turn.card = card ?? null;
	}

	// ---- Save the first card the way the button does ---------------------------------------
	const first = results[0]?.card;
	if (first) {
		const saved = await owner.call('POST', `/api/chat/proposal-cards/${first.id}`, {
			session_id: results[0].sessionId,
			choice: 'apply'
		});
		const artifactId = saved.data?.resolution?.receipt?.artifact_id;
		check('Save puts the model-made artifact in the project', Boolean(artifactId), saved);
		if (artifactId) {
			const { data: version } = await admin
				.from('onto_artifact_versions')
				.select('number, body')
				.eq('artifact_id', artifactId)
				.eq('number', 1)
				.maybeSingle();
			check(
				'version 1 holds the page the card showed',
				version?.body === first.result?.card_details?.body,
				{ chars: version?.body?.length }
			);
		}
	}
} finally {
	if (!keep) await sweep();
	await dropQueuedJobs(admin, owner.userId, startedAt);
}
console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
