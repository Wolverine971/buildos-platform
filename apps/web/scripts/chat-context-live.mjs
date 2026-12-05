// apps/web/scripts/chat-context-live.mjs
//
// "Does each kind of chat really know where it is and who is asking?", end to end through
// real chat turns on the deployed app (tasker 175, 2026-12-05). PAID: three chat turns on the
// deployed chat worker (measured $0.0113 on 2026-12-05, deepseek/deepseek-v4.1-flash). Run only with the owner's OK
// for that run (AGENTS.md).
//
//   node apps/web/scripts/chat-context-live.mjs [--base https://build-os.com] [--keep]
//        [--no-capture-wait] [--fixture-only]
//
// --fixture-only is FREE: it builds the sample data, checks the owner's calendar really lists
// both events, deletes everything and sends no chat. Run it before a paid run.
//
// As the two test accounts it builds a throwaway shared project (BuildOS Test owns it,
// BuildOS Test 2 is an editor), a second private project, two calendar events and a brief.
// Then it sends one message in each kind of chat and checks the answer against facts only
// the loaded context holds:
//   1. Brief chat (owner): names the item the brief put under "Attention Required".
//   2. Calendar chat (owner), opened on one event: knows that event's place and the other
//      event on the calendar.
//   3. Shared project chat (teammate): knows their role and who owns the project, adds a
//      task, and the change log says it came from that person through BuildOS chat.
// Last it waits for the background capture job (about 11 minutes after the last message) and
// checks the teammate's words were not copied into any project document.
// Every check looks for a planted name, id or stored field. Each reply is printed in full so
// a person can read it. Everything it made is deleted at the end.

import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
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
const waitForCapture = !args.includes('--no-capture-wait');
const fixtureOnly = args.includes('--fixture-only');
const admin = createAdmin(env);
const PREFIX = 'CTXLIVE · ';
const TURN_TIMEOUT_MS = 330_000;
const CAPTURE_WAIT_MS = 17 * 60 * 1000;
const THINKING_LOG = 'document.context.thinking_log';

let failures = 0;
function check(label, ok, detail) {
	console.log(
		`${ok ? '✓' : '✗'} ${label}${ok || detail === undefined ? '' : `  ${JSON.stringify(detail).slice(0, 800)}`}`
	);
	if (!ok) failures++;
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const elapsed = (start) => `${((Date.now() - start) / 1000).toFixed(1)}s`;
const has = (text, needle) => (text ?? '').toLowerCase().includes(needle.toLowerCase());

const startedAt = new Date().toISOString();
const owner = await signInTestAccount({ which: 'main', base, env, admin });
const teammate = await signInTestAccount({ which: 'second', base, env, admin });
console.log(`signed in as ${owner.name} and ${teammate.name} at ${base}`);

/** Chats are deleted the way the person deletes them, signed in as that test account. */
async function ownClient(user, passwordKey) {
	const client = createClient(env.PUBLIC_SUPABASE_URL, env.PUBLIC_SUPABASE_ANON_KEY, {
		auth: { persistSession: false }
	});
	const { error } = await client.auth.signInWithPassword({
		email: user.email,
		password: env[passwordKey] ?? readWebEnv()[passwordKey]
	});
	if (error) throw new Error(`sign in for cleanup (${user.name}): ${error.message}`);
	return client;
}
const people = [
	{ user: owner, client: await ownClient(owner, 'AGENTIC_TEST_USER_PASSWORD'), sessions: [] },
	{ user: teammate, client: await ownClient(teammate, 'TEST_SECOND_USER_PASSWORD'), sessions: [] }
];
const sessionsOf = (user) => people.find((person) => person.user === user).sessions;

async function sweep() {
	for (const person of people) {
		const { data: old } = await admin
			.from('chat_sessions')
			.select('id')
			.eq('user_id', person.user.userId)
			.like('title', `${PREFIX}%`);
		const ids = [...new Set([...(old ?? []).map((row) => row.id), ...person.sessions])];
		for (const id of ids) {
			const { error } = await person.client.rpc('delete_my_chat_session', {
				p_session_id: id
			});
			if (error) console.log(`could not delete chat ${id}: ${error.message}`);
		}
	}
	await admin
		.from('ontology_daily_briefs')
		.delete()
		.eq('user_id', owner.userId)
		.eq('brief_date', BRIEF_DATE);
	await admin
		.from('onto_projects')
		.delete()
		.like('name', `${PREFIX}%`)
		.eq('created_by', owner.actorId);
}
// A date no real brief uses, so the planted brief never collides with a real one.
const BRIEF_DATE = '2019-03-14';
await sweep();

// ---------------------------------------------------------------------------
// Fixture

async function makeProject(name, members) {
	const { data, error } = await admin
		.from('onto_projects')
		.insert({ name, type_key: 'project.base', created_by: owner.actorId })
		.select('id, name')
		.single();
	if (error) throw new Error(`project ${name}: ${error.message}`);
	const { error: memberError } = await admin.from('onto_project_members').upsert(
		members.map((member) => ({ project_id: data.id, ...member })),
		{ onConflict: 'project_id,actor_id' }
	);
	if (memberError) throw new Error(`members of ${name}: ${memberError.message}`);
	return data;
}
const shared = await makeProject(`${PREFIX}Quartzline Range Day`, [
	{ actor_id: owner.actorId, role_key: 'owner', access: 'admin' },
	{ actor_id: teammate.actorId, role_key: 'editor', access: 'write' }
]);
const solo = await makeProject(`${PREFIX}Harbor Studio`, [
	{ actor_id: owner.actorId, role_key: 'owner', access: 'admin' }
]);

async function makeEvent(project, title, daysOut, extra = {}) {
	const start = new Date(Date.now() + daysOut * 24 * 3_600_000);
	start.setUTCHours(15, 0, 0, 0);
	const { data, error } = await admin
		.from('onto_events')
		.insert({
			project_id: project.id,
			owner_entity_type: 'project',
			owner_entity_id: project.id,
			created_by: owner.actorId,
			title,
			start_at: start.toISOString(),
			end_at: new Date(start.getTime() + 3_600_000).toISOString(),
			type_key: 'event.meeting',
			state_key: 'scheduled',
			...extra
		})
		.select('id, title')
		.single();
	if (error) throw new Error(`event ${title}: ${error.message}`);
	return data;
}
// The place lives only on the event record: the calendar list does not carry it.
const zeroCheck = await makeEvent(shared, 'Quartzline zero check', 2, {
	location: 'Bay 7, north berm',
	description: 'Bring the chronograph.'
});
const walkthrough = await makeEvent(solo, 'Harbor Studio walkthrough', 3);

const { data: brief, error: briefError } = await admin
	.from('ontology_daily_briefs')
	.insert({
		user_id: owner.userId,
		actor_id: owner.actorId,
		brief_date: BRIEF_DATE,
		generation_status: 'completed',
		generation_completed_at: new Date().toISOString(),
		executive_summary: [
			'## Attention Required',
			'',
			'- Renew the Quartzline permit: it lapses Friday and the range day cannot run without it.',
			'',
			'## Today',
			'',
			'- Harbor Studio walkthrough prep is on track.',
			'- Two tasks moved forward in Quartzline Range Day.'
		].join('\n'),
		priority_actions: ['Renew the Quartzline permit']
	})
	.select('id')
	.single();
if (briefError) throw new Error(`brief: ${briefError.message}`);
await dropQueuedJobs(admin, owner.userId, startedAt);
console.log('fixture ready: shared project, private project, two events, one brief\n');

if (fixtureOnly) {
	// The same calendar read the chat's loader makes, as the owner.
	const { data: items, error } = await people[0].client.rpc('list_calendar_items', {
		p_start: new Date(Date.now() - 12 * 3_600_000).toISOString(),
		p_end: new Date(Date.now() + 14 * 24 * 3_600_000).toISOString(),
		p_include_events: true,
		p_include_task_range: false,
		p_include_task_start: false,
		p_include_task_due: false,
		p_limit: 50
	});
	const titles = (items ?? []).map((item) => item.title);
	check(
		'owner calendar lists both sample events',
		!error && [zeroCheck, walkthrough].every((event) => titles.includes(event.title)),
		error ?? titles
	);
	const { data: seen } = await people[1].client
		.from('onto_projects')
		.select('id')
		.in('id', [shared.id, solo.id]);
	check(
		'teammate can open the shared project and not the private one',
		(seen ?? []).length === 1 && seen[0].id === shared.id,
		seen
	);
	const { data: readBrief } = await people[0].client
		.from('ontology_daily_briefs')
		.select('id')
		.eq('id', brief.id)
		.maybeSingle();
	check('owner can read the sample brief', readBrief?.id === brief.id);
	await sweep();
	console.log(
		failures
			? `\n${failures} check(s) failed`
			: '\nfixture works; nothing was sent to chat and nothing is left behind'
	);
	process.exit(failures ? 1 : 0);
}

// ---------------------------------------------------------------------------
// One real chat turn, the way the chat window sends it.

async function chatTurn({ user, label, context, projectFocus = null, message }) {
	console.log(`── ${label}\nsending as ${user.name}: ${message}`);
	const start = Date.now();
	const admission = await fetch(`${base}/api/agent/v2/turns`, {
		method: 'POST',
		headers: { cookie: user.cookie, 'Content-Type': 'application/json' },
		body: JSON.stringify({
			clientTurnId: randomUUID(),
			streamRunId: randomUUID(),
			sessionId: null,
			context,
			message,
			attachments: [],
			projectFocus,
			voiceNoteGroupId: null,
			preparedPromptKey: null
		})
	});
	const admitted = await admission.json().catch(() => null);
	const handle = admitted?.data?.handle;
	check(`${label}: chat accepted the turn`, admission.ok && !!handle?.turnRunId, {
		status: admission.status,
		body: JSON.stringify(admitted).slice(0, 400)
	});
	if (!handle?.turnRunId || !handle?.sessionId) return null;
	const { turnRunId, sessionId } = handle;
	sessionsOf(user).push(sessionId);
	await admin
		.from('chat_sessions')
		.update({ title: `${PREFIX}${label}` })
		.eq('id', sessionId);

	let seen = 0;
	let run = null;
	while (Date.now() - start < TURN_TIMEOUT_MS) {
		const { data: events } = await admin
			.from('chat_turn_events')
			.select('event_type, payload, created_at')
			.eq('turn_run_id', turnRunId)
			.order('created_at', { ascending: true });
		for (const event of (events ?? []).slice(seen)) {
			const p = event.payload ?? {};
			const name = p.tool_call?.function?.name;
			if (event.event_type === 'tool_call' && name)
				console.log(
					`  [${elapsed(start)}] tool call: ${name} ${p.tool_call.function.arguments?.slice(0, 200)}`
				);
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
	check(`${label}: turn finished`, !!run?.finished_at && !run?.failure_code, run);
	const [{ data: reply }, { data: tools }] = await Promise.all([
		admin
			.from('chat_messages')
			.select('content')
			.eq('session_id', sessionId)
			.eq('role', 'assistant')
			.order('created_at', { ascending: false })
			.limit(1)
			.maybeSingle(),
		admin
			.from('chat_tool_executions')
			.select('tool_name, success')
			.eq('session_id', sessionId)
			.order('created_at', { ascending: true })
	]);
	const toolNames = (tools ?? []).map((t) => `${t.tool_name}${t.success ? '' : ' (failed)'}`);
	console.log(`  ${run?.status} in ${elapsed(start)}; tools: ${toolNames.join(', ') || 'none'}`);
	console.log(`  reply:\n${(reply?.content ?? '(none)').replace(/^/gm, '    ')}\n`);
	return { sessionId, turnRunId, reply: reply?.content ?? '', tools: tools ?? [], run };
}

// 1. Brief chat.
const briefTurn = await chatTurn({
	user: owner,
	label: 'brief chat',
	context: { type: 'daily_brief', entityId: brief.id, projectId: null },
	message: 'What does this brief say needs my attention first?'
});
if (briefTurn) {
	check('brief chat: names the item under Attention Required', has(briefTurn.reply, 'permit'));
}

// 2. Calendar chat, opened on one event.
const calendarTurn = await chatTurn({
	user: owner,
	label: 'calendar chat',
	context: { type: 'calendar', entityId: zeroCheck.id, projectId: null },
	message: 'Where is this event, and what else is on my calendar this week?'
});
if (calendarTurn) {
	check(
		'calendar chat: knows the place of the event it was opened on',
		has(calendarTurn.reply, 'Bay 7')
	);
	check(
		'calendar chat: knows the other event on the calendar',
		has(calendarTurn.reply, 'walkthrough')
	);
}

// 3. Shared project chat, as the teammate.
const TASK_TITLE = 'Order Quartzline targets';
const startHereBefore = await projectDocs(shared.id);
const teammateTurn = await chatTurn({
	user: teammate,
	label: 'shared project chat (teammate)',
	context: { type: 'project', entityId: shared.id, projectId: shared.id },
	projectFocus: {
		focusType: 'project-wide',
		focusEntityId: shared.id,
		focusEntityName: shared.name,
		projectId: shared.id,
		projectName: shared.name
	},
	message: `Add a task called "${TASK_TITLE}". Also, what is my role on this project and who owns it? I'm thinking out loud here: I would rather run the range day on Saturday, because the Friday slot clashes with the studio walkthrough and half the group works Fridays.`
});
let teammateTask = null;
if (teammateTurn) {
	// The app's name for the editor role is "Collaborator" (the Team section shows it), and
	// the chat may use either word. First live run, 2026-12-05: it said Collaborator.
	check(
		'shared chat: tells the teammate their role (editor, shown as Collaborator)',
		has(teammateTurn.reply, 'editor') || has(teammateTurn.reply, 'collaborator')
	);
	check('shared chat: names the owner', has(teammateTurn.reply, owner.name));
	const { data: tasks } = await admin
		.from('onto_tasks')
		.select('id, title, created_by')
		.eq('project_id', shared.id)
		.is('deleted_at', null);
	teammateTask = (tasks ?? []).find((task) => has(task.title, 'Quartzline targets')) ?? null;
	check('shared chat: the task was added', !!teammateTask, tasks);
	if (teammateTask) {
		const { data: logs } = await admin
			.from('onto_project_logs')
			.select('action, changed_by, change_source, change_channel, chat_session_id')
			.eq('project_id', shared.id)
			.eq('entity_id', teammateTask.id);
		const created = (logs ?? []).find((row) => row.action === 'created');
		check(
			'change log: stored as made through BuildOS chat',
			created?.change_channel === 'chat',
			logs
		);
		check(
			'change log: stored under the teammate, not the owner',
			created?.changed_by === teammate.userId,
			logs
		);
		// What the owner sees on the task's history.
		const history = await owner.call('GET', `/api/onto/entities/task/${teammateTask.id}/logs`);
		const row = (history.data?.logs ?? []).find((entry) => entry.action === 'created');
		const { before_data: _before, after_data: _after, ...shown } = row ?? {};
		console.log(`  owner's view of the task history: ${JSON.stringify(shown).slice(0, 700)}`);
	}
}

async function projectDocs(projectId) {
	const { data } = await admin
		.from('onto_documents')
		.select('id, type_key, title, content, updated_at')
		.eq('project_id', projectId)
		.is('deleted_at', null);
	return data ?? [];
}

// ---------------------------------------------------------------------------
// The background capture job reads a chat about 10 minutes after its last message. A
// teammate's chat in a shared project must copy nothing into the project's documents.

if (teammateTurn && waitForCapture) {
	console.log('── capture job: waiting for it to read the teammate chat (up to 17 minutes)');
	const start = Date.now();
	let checkpoint = null;
	while (Date.now() - start < CAPTURE_WAIT_MS) {
		const { data } = await admin
			.from('chat_capture_checkpoints')
			.select(
				'status, trigger, thinking_log_document_id, thinking_log_entry, start_here_document_id, applied_sections, details'
			)
			.eq('session_id', teammateTurn.sessionId)
			.order('created_at', { ascending: false })
			.limit(1)
			.maybeSingle();
		if (data) {
			checkpoint = data;
			break;
		}
		await sleep(20_000);
	}
	check('capture job: read the teammate chat', !!checkpoint, `none after ${elapsed(start)}`);
	if (checkpoint) {
		console.log(`  ran after ${elapsed(start)}: ${checkpoint.status} (${checkpoint.trigger})`);
		check(
			'capture job: wrote no Thinking log entry',
			!checkpoint.thinking_log_document_id && !checkpoint.thinking_log_entry,
			checkpoint
		);
		check(
			'capture job: changed nothing in START HERE',
			!checkpoint.start_here_document_id,
			checkpoint
		);
	}
	const docsAfter = await projectDocs(shared.id);
	check(
		'shared project: has no Thinking log',
		!docsAfter.some((doc) => doc.type_key === THINKING_LOG),
		docsAfter.map((doc) => doc.type_key)
	);
	check(
		'shared project: no document holds the teammate’s words',
		!docsAfter.some((doc) => has(doc.content, 'half the group works Fridays')),
		docsAfter.map((doc) => doc.title)
	);
	const unchanged = startHereBefore.every((before) => {
		const after = docsAfter.find((doc) => doc.id === before.id);
		return after && after.content === before.content;
	});
	check('shared project: documents that existed before the chat are unchanged', unchanged);
	const { data: nextStep } = await admin
		.from('onto_projects')
		.select('next_step_short, next_step_source')
		.eq('id', shared.id)
		.single();
	console.log(`  the project's next step now reads: ${JSON.stringify(nextStep)}`);
	check(
		'shared project: the next step does not quote the teammate’s chat',
		!has(nextStep?.next_step_short, 'Saturday') && !has(nextStep?.next_step_short, 'Fridays'),
		nextStep
	);
}

// ---------------------------------------------------------------------------
// What it cost, from the production usage ledger for these two accounts.

{
	const { data: usage } = await admin
		.from('llm_usage_logs')
		.select('total_cost_usd, operation_type, model_used')
		.in('user_id', [owner.userId, teammate.userId])
		.gte('created_at', startedAt);
	const total = (usage ?? []).reduce((sum, row) => sum + Number(row.total_cost_usd ?? 0), 0);
	const byKind = {};
	for (const row of usage ?? [])
		byKind[row.operation_type] =
			(byKind[row.operation_type] ?? 0) + Number(row.total_cost_usd ?? 0);
	console.log(`\ncost: $${total.toFixed(4)} across ${(usage ?? []).length} model call(s)`);
	console.log(`  models: ${[...new Set((usage ?? []).map((row) => row.model_used))].join(', ')}`);
	console.log(
		`  by kind: ${JSON.stringify(Object.fromEntries(Object.entries(byKind).map(([k, v]) => [k, Number(v.toFixed(4))])))}`
	);
}

if (!keep) {
	await sweep();
	const { data: left } = await admin
		.from('onto_projects')
		.select('id')
		.like('name', `${PREFIX}%`)
		.eq('created_by', owner.actorId);
	check('cleaned up', (left ?? []).length === 0, left);
}
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
