// apps/web/scripts/chat-usage-baseline.mjs
//
// "What does a chat message really cost and how long does the AI take?", from the usage log
// of real chats (tasker 176, 2026-12-05). FREE and read-only: it reads `llm_usage_logs` and
// prints averages. No model call, no write, no names, ids or message text in the output.
//
//   node apps/web/scripts/chat-usage-baseline.mjs [--days 21] [--until 2026-12-05] [--json]
//
// --days N    length of the window (default 21)
// --until D   last day of the window, as YYYY-MM-DD (default: now)
// --json      print one JSON object instead of tables (to save and compare later)
//
// To compare before and after a deploy, run it twice with windows on each side of the deploy
// day, for example `--until 2026-12-05` and, two weeks later, `--days 14`.
//
// How to read it:
// - "Per kind of model call" is every chat model call by job. `agentic_chat_worker_stream` is
//   one pass of the chat model; a message is several passes, one per round of lookups.
//   `agentic_chat_context_finder_*` is the picker (which records to load first), and
//   `agentic_chat_tool_selection` is the tool trimmer.
// - "Per message" groups the chat model's passes by turn. Picker calls carry no turn id, so
//   they are matched to the message of the same chat that started closest in time.
// - Messages with and without the picker are different chats by different accounts. The two
//   rows are not a fair test of the picker; a fair test is before against after.

import { createAdmin, readWebEnv } from './lib/test-accounts.mjs';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
	const i = args.indexOf(`--${name}`);
	return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const days = Number(flag('days', '21'));
const untilArg = flag('until', null);
const until = untilArg ? new Date(`${untilArg}T23:59:59.999Z`) : new Date();
if (!Number.isFinite(days) || days <= 0 || Number.isNaN(until.getTime())) {
	console.error('Usage: chat-usage-baseline.mjs [--days 21] [--until YYYY-MM-DD] [--json]');
	process.exit(1);
}
const since = new Date(until.getTime() - days * 86_400_000);
const asJson = args.includes('--json');

const admin = createAdmin(readWebEnv());
const PAGE = 1000;
const MAX_ROWS = 200_000;
let rows = [];
for (let from = 0; from < MAX_ROWS; from += PAGE) {
	const { data, error } = await admin
		.from('llm_usage_logs')
		.select(
			'created_at,operation_type,model_used,total_cost_usd,response_time_ms,turn_run_id,stream_run_id,chat_session_id,prompt_tokens'
		)
		.like('operation_type', 'agentic_chat%')
		.gte('created_at', since.toISOString())
		.lte('created_at', until.toISOString())
		.order('created_at', { ascending: true })
		.range(from, from + PAGE - 1);
	if (error) throw new Error(`Reading the usage log failed: ${error.message}`);
	rows = rows.concat(data);
	if (data.length < PAGE) break;
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const pct = (xs, p) => {
	const sorted = [...xs].sort((a, b) => a - b);
	return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : 0;
};
const usd = (row) => Number(row.total_cost_usd ?? 0);
const isPicker = (row) => row.operation_type.startsWith('agentic_chat_context_finder');
const isPass = (row) => row.operation_type === 'agentic_chat_worker_stream';

// Per kind of model call.
const byKind = new Map();
for (const row of rows) {
	if (!byKind.has(row.operation_type)) byKind.set(row.operation_type, []);
	byKind.get(row.operation_type).push(row);
}
const kinds = [...byKind]
	.map(([kind, set]) => ({
		kind,
		calls: set.length,
		avgUsd: +mean(set.map(usd)).toFixed(6),
		typicalMs: pct(
			set.map((row) => row.response_time_ms),
			0.5
		),
		slowMs: pct(
			set.map((row) => row.response_time_ms),
			0.95
		),
		totalUsd: +set.reduce((sum, row) => sum + usd(row), 0).toFixed(3),
		avgPromptTokens: Math.round(mean(set.map((row) => row.prompt_tokens ?? 0)))
	}))
	.sort((a, b) => b.totalUsd - a.totalUsd);

// The chat model in use (passes only).
const models = new Map();
for (const row of rows.filter(isPass))
	models.set(row.model_used, (models.get(row.model_used) ?? 0) + 1);

// Per message: the chat model's passes and the tool trimmer, grouped by turn.
const turns = new Map();
for (const row of rows) {
	if (!isPass(row) && row.operation_type !== 'agentic_chat_tool_selection') continue;
	const key = row.turn_run_id ?? row.stream_run_id;
	if (!key) continue;
	const at = Date.parse(row.created_at);
	const turn = turns.get(key) ?? {
		chat: row.chat_session_id,
		first: at,
		last: at,
		usd: 0,
		passes: 0,
		passMs: 0,
		picker: []
	};
	turn.first = Math.min(turn.first, at);
	turn.last = Math.max(turn.last, at);
	turn.usd += usd(row);
	if (isPass(row)) {
		turn.passes += 1;
		turn.passMs += row.response_time_ms ?? 0;
	}
	turns.set(key, turn);
}
const messages = [...turns.values()];
const byChat = new Map();
for (const turn of messages) {
	if (!byChat.has(turn.chat)) byChat.set(turn.chat, []);
	byChat.get(turn.chat).push(turn);
}
let unmatchedPickerCalls = 0;
for (const row of rows.filter(isPicker)) {
	const at = Date.parse(row.created_at);
	const near = (byChat.get(row.chat_session_id) ?? []).filter(
		(turn) => at >= turn.first - 20_000 && at <= turn.last + 5_000
	);
	if (!near.length) {
		unmatchedPickerCalls += 1;
		continue;
	}
	near.sort((a, b) => Math.abs(a.first - at) - Math.abs(b.first - at))[0].picker.push(row);
}
const pickerUsd = (turn) => turn.picker.reduce((sum, row) => sum + usd(row), 0);
const describe = (set) => ({
	messages: set.length,
	typicalUsd: +pct(
		set.map((turn) => turn.usd + pickerUsd(turn)),
		0.5
	).toFixed(5),
	avgUsd: +mean(set.map((turn) => turn.usd + pickerUsd(turn))).toFixed(5),
	typicalPasses: pct(
		set.map((turn) => turn.passes),
		0.5
	),
	avgPasses: +mean(set.map((turn) => turn.passes)).toFixed(2),
	typicalModelSeconds: +(
		pct(
			set.map((turn) => turn.passMs),
			0.5
		) / 1000
	).toFixed(1),
	avgModelSeconds: +(mean(set.map((turn) => turn.passMs)) / 1000).toFixed(1),
	pickerCalls: +mean(set.map((turn) => turn.picker.length)).toFixed(2),
	pickerUsd: +mean(set.map(pickerUsd)).toFixed(5)
});

const report = {
	window: { from: since.toISOString().slice(0, 10), to: until.toISOString().slice(0, 10), days },
	modelCalls: rows.length,
	totalUsd: +rows.reduce((sum, row) => sum + usd(row), 0).toFixed(3),
	chatModels: Object.fromEntries(models),
	perKind: kinds,
	perMessage: {
		all: describe(messages),
		withPicker: describe(messages.filter((turn) => turn.picker.length > 0)),
		withoutPicker: describe(messages.filter((turn) => turn.picker.length === 0))
	},
	unmatchedPickerCalls
};

if (asJson) {
	console.log(JSON.stringify(report, null, 1));
} else {
	console.log(
		`Chat usage, ${report.window.from} to ${report.window.to} (${days} days): ${report.modelCalls} model calls, $${report.totalUsd}`
	);
	console.log('Chat model (passes):', report.chatModels);
	console.log('\nPer kind of model call');
	console.table(report.perKind);
	console.log('Per message (cost includes the picker; seconds are the chat model only)');
	console.table(report.perMessage);
	if (unmatchedPickerCalls)
		console.log(`${unmatchedPickerCalls} picker calls could not be matched to a message.`);
}
