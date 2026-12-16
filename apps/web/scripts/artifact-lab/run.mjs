// apps/web/scripts/artifact-lab/run.mjs
//
// "Can the chat's low-cost model write a good page?" A small lab, not product code.
// It asks the model for five kinds of page plus two edits, saves what came back, and
// assembles each into a complete page. check.mjs then opens every page in a locked frame.
//
//   node apps/web/scripts/artifact-lab/run.mjs --dry-run          FREE: prints prompt sizes and a cost estimate
//   node apps/web/scripts/artifact-lab/run.mjs --fake             FREE: uses hand-written replies in fixtures/
//        [--fixtures dir]
//   node apps/web/scripts/artifact-lab/run.mjs --paid-ok          PAID: real model calls. Owner's OK needed for every run (AGENTS.md)
//        [--only status,crunch] [--cap 0.75] [--run name] [--model id]
//
// Measured 2026-12-16 on deepseek/deepseek-v4.1-flash-1214: all 9 calls cost $0.0143 and took
// about 2 minutes in total (out/deepseek-1).
//
// PAID runs read PRIVATE_OPENROUTER_API_KEY from apps/web/.env and the chat worker's model
// (AGENTIC_CHAT_OPENROUTER_MODEL) from apps/worker/.env, send only made-up sample data (cases.mjs), ask for hosts that keep no data,
// and stop before any call that could take total spend past --cap (default $0.75).
// Results go to apps/web/scripts/artifact-lab/out/<run>/ (not committed).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CASES, RUNS } from './cases.mjs';
import { applyEdits, extractPage, lintBody } from './parse.mjs';
import { WRITER_RULES, editorRules, editorUserMessage, writerUserMessage } from './rules.mjs';
import { assemblePage } from './shell.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);

const dryRun = flag('--dry-run');
const fake = flag('--fake');
const paidOk = flag('--paid-ok');
const only = option('--only', '')?.split(',').filter(Boolean) ?? [];
const cap = Number(option('--cap', '0.75'));
const runName = option(
	'--run',
	fake ? 'fake' : new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
);
const outDir = join(HERE, 'out', runName);

// Budgeted at the dearer of the model's listed rates (model-config.ts), doubled for peak hours.
const WORST_INPUT_PER_M = 0.6;
const WORST_OUTPUT_PER_M = 2.4;
const MAX_TOKENS = { plain: 16_000, thinking: 40_000 };
const CALL_TIMEOUT_MS = 300_000;

if (!dryRun && !fake && !paidOk) {
	console.error(
		"Pick one: --dry-run (free), --fake (free) or --paid-ok (real model calls, needs the owner's OK)."
	);
	process.exit(2);
}

function readEnv(path) {
	return Object.fromEntries(
		readFileSync(path, 'utf8')
			.split('\n')
			.filter((line) => /^[A-Z0-9_]+=/.test(line))
			.map((line) => {
				const i = line.indexOf('=');
				return [line.slice(0, i), line.slice(i + 1).replace(/^["']|["']$/g, '')];
			})
	);
}

// The one pinned copy: the file the web app serves to artifact pages.
const chartJs = readFileSync(
	join(HERE, '..', '..', 'static', 'vendor', 'chartjs-4.4.1', 'chart.umd.min.js'),
	'utf8'
);
const save = (dir, name, text) => {
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, name), text);
};
const roughTokens = (text) => Math.ceil(text.length / 3.6);

function messagesFor(run, bodies) {
	const testCase = CASES[run.case];
	if (run.editOf) {
		const base = bodies[run.editOf];
		if (!base) return null;
		return [
			{ role: 'system', content: editorRules() },
			{
				role: 'user',
				content: editorUserMessage({
					request: run.request,
					body: base,
					data: testCase.data.A
				})
			}
		];
	}
	return [
		{ role: 'system', content: WRITER_RULES },
		{
			role: 'user',
			content: writerUserMessage({ brief: testCase.brief, data: testCase.data.A })
		}
	];
}

/** One streamed call. Returns the text plus what it cost and how fast it came. */
async function callModel({ model, apiKey, messages, thinking }) {
	const started = Date.now();
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), CALL_TIMEOUT_MS);
	const meta = { model, thinking, finish_reason: null, provider: null, usage: null, error: null };
	let text = '';
	let firstTextAt = null;
	let firstAnyAt = null;
	try {
		const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
			method: 'POST',
			headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
			signal: controller.signal,
			body: JSON.stringify({
				model,
				messages,
				max_tokens: thinking ? MAX_TOKENS.thinking : MAX_TOKENS.plain,
				temperature: 0.7,
				stream: true,
				stream_options: { include_usage: true },
				usage: { include: true },
				reasoning: thinking ? { effort: 'high', exclude: true } : { enabled: false },
				provider: { allow_fallbacks: true, data_collection: 'deny', zdr: true }
			})
		});
		if (!response.ok) {
			meta.error = `HTTP ${response.status}: ${(await response.text()).slice(0, 400)}`;
			return { text, meta };
		}
		const decoder = new TextDecoder();
		let buffer = '';
		for await (const chunk of response.body) {
			buffer += decoder.decode(chunk, { stream: true });
			let newline;
			while ((newline = buffer.indexOf('\n')) !== -1) {
				const line = buffer.slice(0, newline).trim();
				buffer = buffer.slice(newline + 1);
				if (!line.startsWith('data:')) continue;
				const payload = line.slice(5).trim();
				if (payload === '[DONE]') continue;
				let event;
				try {
					event = JSON.parse(payload);
				} catch {
					continue;
				}
				if (event.error) meta.error = JSON.stringify(event.error).slice(0, 400);
				if (event.provider) meta.provider = event.provider;
				if (event.usage) meta.usage = event.usage;
				const choice = event.choices?.[0];
				if (!choice) continue;
				if (choice.finish_reason) meta.finish_reason = choice.finish_reason;
				const delta = choice.delta ?? {};
				if ((delta.content || delta.reasoning) && firstAnyAt === null)
					firstAnyAt = Date.now();
				if (delta.content) {
					if (firstTextAt === null) firstTextAt = Date.now();
					text += delta.content;
				}
			}
		}
	} catch (error) {
		meta.error =
			error.name === 'AbortError'
				? `timed out after ${CALL_TIMEOUT_MS / 1000}s`
				: String(error.message ?? error);
	} finally {
		clearTimeout(timer);
	}
	const ended = Date.now();
	const usage = meta.usage ?? {};
	const outputTokens = usage.completion_tokens ?? roughTokens(text);
	const reasoningTokens = usage.completion_tokens_details?.reasoning_tokens ?? 0;
	meta.seconds_total = (ended - started) / 1000;
	meta.seconds_to_first_token = firstAnyAt ? (firstAnyAt - started) / 1000 : null;
	meta.seconds_to_first_text = firstTextAt ? (firstTextAt - started) / 1000 : null;
	meta.input_tokens = usage.prompt_tokens ?? null;
	meta.cached_input_tokens = usage.prompt_tokens_details?.cached_tokens ?? null;
	meta.output_tokens = outputTokens;
	meta.reasoning_tokens = reasoningTokens;
	meta.text_tokens_per_second =
		firstTextAt && ended > firstTextAt
			? (outputTokens - reasoningTokens) / ((ended - firstTextAt) / 1000)
			: null;
	meta.cost_usd = typeof usage.cost === 'number' ? usage.cost : null;
	return { text, meta };
}

const selected = RUNS.filter((run) => only.length === 0 || only.includes(run.id));
const bodies = {};
const results = [];
let spent = 0;

// A tweak can be run on its own against a page written by an earlier run.
for (const run of RUNS) {
	const earlier = join(outDir, run.id, 'body.html');
	if (!selected.includes(run) && existsSync(earlier))
		bodies[run.id] = readFileSync(earlier, 'utf8');
}

let env = {};
let model = option('--model', null);
if (paidOk) {
	// The key comes from the web app's env file; the model is the one the chat worker acts with.
	const workerEnv = readEnv(join(HERE, '..', '..', '..', 'worker', '.env'));
	env = { ...workerEnv, ...readEnv(join(HERE, '..', '..', '.env')) };
	model ??= workerEnv.AGENTIC_CHAT_OPENROUTER_MODEL;
	if (!env.PRIVATE_OPENROUTER_API_KEY || !model) {
		console.error(
			'Need PRIVATE_OPENROUTER_API_KEY (apps/web/.env) and AGENTIC_CHAT_OPENROUTER_MODEL (apps/worker/.env).'
		);
		process.exit(2);
	}
	console.log(
		`PAID run "${runName}" on ${model}. Stops before spend could pass $${cap.toFixed(2)}.`
	);
}

if (dryRun) {
	let worst = 0;
	console.log('FREE dry run. Nothing is sent anywhere.\n');
	for (const run of selected) {
		const messages = messagesFor(run, {
			status: '<!-- the status page body, about 300 lines -->\n'.repeat(60)
		});
		const inputTokens = roughTokens(messages.map((m) => m.content).join('\n'));
		const maxOut = run.thinking ? MAX_TOKENS.thinking : MAX_TOKENS.plain;
		const callWorst = (inputTokens * WORST_INPUT_PER_M + maxOut * WORST_OUTPUT_PER_M) / 1e6;
		worst += callWorst;
		console.log(
			`${run.id.padEnd(14)} ${run.editOf ? 'edit ' : 'write'} ${run.thinking ? 'thinking' : 'plain   '}  ~${inputTokens} tokens in, up to ${maxOut} out, worst case $${callWorst.toFixed(3)}`
		);
	}
	console.log(
		`\n${selected.length} calls. Absolute worst case $${worst.toFixed(2)} (every call hits its limit at peak price).`
	);
	console.log(`Rules prompt: ~${roughTokens(WRITER_RULES)} tokens.`);
	process.exit(0);
}

for (const run of selected) {
	const testCase = CASES[run.case];
	const dir = join(outDir, run.id);
	const messages = messagesFor(run, bodies);
	if (!messages) {
		console.log(`- ${run.id}: skipped, "${run.editOf}" has no page to edit`);
		results.push({ id: run.id, skipped: `no "${run.editOf}" page to edit` });
		continue;
	}

	let reply;
	let meta;
	if (fake) {
		const fixture = join(option('--fixtures', join(HERE, 'fixtures')), `${run.id}.txt`);
		if (!existsSync(fixture)) continue;
		reply = readFileSync(fixture, 'utf8');
		meta = {
			model: 'hand-written fixture',
			thinking: run.thinking,
			finish_reason: 'stop',
			cost_usd: 0,
			output_tokens: roughTokens(reply),
			reasoning_tokens: 0
		};
	} else {
		const inputTokens = roughTokens(messages.map((m) => m.content).join('\n'));
		const maxOut = run.thinking ? MAX_TOKENS.thinking : MAX_TOKENS.plain;
		const callWorst = (inputTokens * WORST_INPUT_PER_M + maxOut * WORST_OUTPUT_PER_M) / 1e6;
		if (spent + callWorst > cap) {
			console.log(
				`- ${run.id}: NOT RUN, it could take spend past the $${cap.toFixed(2)} cap (spent $${spent.toFixed(4)})`
			);
			results.push({ id: run.id, skipped: 'spend cap' });
			continue;
		}
		process.stdout.write(
			`- ${run.id}: asking ${model}${run.thinking ? ' (thinking)' : ''} ... `
		);
		({ text: reply, meta } = await callModel({
			model,
			apiKey: env.PRIVATE_OPENROUTER_API_KEY,
			messages,
			thinking: run.thinking
		}));
		const cost =
			meta.cost_usd ??
			((meta.input_tokens ?? inputTokens) * WORST_INPUT_PER_M +
				meta.output_tokens * WORST_OUTPUT_PER_M) /
				1e6;
		meta.cost_is_estimate = meta.cost_usd === null;
		spent += cost;
		console.log(
			`${meta.error ? `ERROR ${meta.error}` : meta.finish_reason}, ${meta.seconds_total.toFixed(1)}s, ${meta.output_tokens} tokens out (${meta.reasoning_tokens} thinking), $${cost.toFixed(4)}${meta.cost_is_estimate ? ' est.' : ''}`
		);
	}

	save(
		dir,
		'prompt.txt',
		messages.map((m) => `===== ${m.role} =====\n${m.content}`).join('\n\n')
	);
	save(dir, 'reply.txt', reply);

	const outcome = {
		id: run.id,
		case: run.case,
		name: testCase.name,
		family: testCase.family,
		thinking: run.thinking,
		editOf: run.editOf ?? null,
		request: run.request ?? null,
		meta
	};
	let body = null;
	let title = testCase.name;
	if (run.editOf) {
		const edit = applyEdits(bodies[run.editOf], reply);
		outcome.edit = {
			ok: edit.ok,
			blocks: edit.blocks,
			exact: edit.exact,
			loose: edit.loose,
			failed: edit.failed,
			finished: edit.finished
		};
		if (edit.ok) body = edit.body;
	} else {
		const page = extractPage(reply);
		outcome.format = { ok: page.ok, finished: page.finished, problems: page.problems };
		if (page.ok) {
			body = page.body;
			title = page.title || title;
		}
	}
	if (body) {
		bodies[run.id] = body;
		outcome.title = title;
		outcome.lint = lintBody(body);
		outcome.body_lines = body.split('\n').length;
		save(dir, 'body.html', body);
		save(dir, 'page.html', assemblePage({ title, body, data: testCase.data.A, chartJs }));
		save(dir, 'page-b.html', assemblePage({ title, body, data: testCase.data.B, chartJs }));
	}
	save(dir, 'outcome.json', JSON.stringify(outcome, null, 2));
	results.push(outcome);
}

save(
	outDir,
	'run.json',
	JSON.stringify(
		{
			run: runName,
			model: fake ? 'fixture' : model,
			paid: paidOk,
			spent_usd: spent,
			cap_usd: cap,
			at: new Date().toISOString(),
			results
		},
		null,
		2
	)
);
console.log(`\nSaved to ${outDir}`);
if (paidOk) console.log(`Total spend: $${spent.toFixed(4)}`);
console.log(`Next (free): node apps/web/scripts/artifact-lab/check.mjs --run ${runName}`);
