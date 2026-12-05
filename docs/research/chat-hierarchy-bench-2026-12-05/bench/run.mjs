// docs/research/chat-hierarchy-bench-2026-12-05/bench/run.mjs
// Runs the bench: every arm on every question, a small Claude model standing in for the
// chat model. Usage:
//   node run.mjs [--arms today,map] [--scenarios S01,S02] [--reps 1] [--concurrency 4] [--model haiku] [--tag haiku]
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { buildWorld, indexWorld } from './world.mjs';
import { buildSections, renderSystem } from './context.mjs';
import { armTools } from './arms.mjs';
import { SCENARIOS, ARMS } from './scenarios.mjs';
import { scoutFor, runClaude } from './scout.mjs';

const HERE = new URL('.', import.meta.url).pathname;
const arg = (name, fallback) => {
	const i = process.argv.indexOf(`--${name}`);
	return i > -1 ? process.argv[i + 1] : fallback;
};
const armIds = arg('arms', ARMS.map((a) => a.id).join(',')).split(',');
const scenarioIds = arg('scenarios', SCENARIOS.map((s) => s.id).join(',')).split(',');
const reps = Number(arg('reps', '1'));
const concurrency = Number(arg('concurrency', '4'));
const model = arg('model', 'haiku');
const tag = arg('tag', model);
const OUT = `${HERE}results/${tag}`;
mkdirSync(OUT, { recursive: true });
mkdirSync(`${HERE}tmp`, { recursive: true });

const w = buildWorld();
const ix = indexWorld(w);
const norm = (s) => String(s).toLowerCase().replace(/\*\*/g, '').replace(/\s+/g, ' ');

export function grade(scenario, answer) {
	const a = norm(answer);
	const groups = scenario.facts.map((group) => group.some((phrase) => a.includes(phrase)));
	return {
		hit: groups.filter(Boolean).length,
		of: groups.length,
		correct: groups.every(Boolean),
		mentionsNotMine: (scenario.notMine ?? []).filter((phrase) => a.includes(phrase))
	};
}

async function prepare(scenario, arm) {
	const { sections, afterUserMessage } = buildSections(w, scenario.door, {
		map: arm.map,
		pathsTools: arm.tools === 'paths',
		neighbors: Boolean(arm.neighbors),
		lite: Boolean(arm.lite)
	});
	let scout = null;
	if (arm.scout) {
		scout = await scoutFor(w, scenario, arm.scout === 'strict' ? 'strict' : 'safe');
		sections.push(['Working From', scout.block]);
	}
	const system = renderSystem(sections);
	const profile = scenario.door.type === 'project' ? 'project' : 'global';
	const project = scenario.door.type === 'project' ? ix.k(scenario.door.project).id : null;
	const tools = armTools(arm.tools, w, { profile, project });
	const toolChars = JSON.stringify(
		tools.map(({ name, description, inputSchema }) => ({
			name,
			description,
			parameters: inputSchema
		}))
	).length;
	const user = afterUserMessage
		? `${scenario.ask}\n\n<context_for_this_chat>\n${afterUserMessage}\n</context_for_this_chat>`
		: scenario.ask;
	const sectionChars = Object.fromEntries(
		sections.map(([title, content]) => [title, content.length])
	);
	return {
		system,
		user,
		profile,
		project,
		toolCount: tools.length,
		toolChars,
		sectionChars,
		scout
	};
}

async function runOne(scenario, arm, rep) {
	const key = `${arm.id}__${scenario.id}__r${rep}`;
	const file = `${OUT}/${key}.json`;
	if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
	const prep = await prepare(scenario, arm);
	const log = `${HERE}tmp/${tag}-${key}.log`;
	rmSync(log, { force: true });
	const cfg = `${HERE}tmp/${tag}-${key}.mcp.json`;
	writeFileSync(
		cfg,
		JSON.stringify({
			mcpServers: {
				buildos: {
					command: 'node',
					args: [`${HERE}mcp-server.mjs`],
					env: {
						BENCH_ARM: arm.tools,
						BENCH_PROFILE: prep.profile,
						BENCH_PROJECT: prep.project ?? '',
						BENCH_LOG: log
					}
				}
			}
		})
	);
	const started = Date.now();
	if (process.env.BENCH_DRIVER === 'openrouter') {
		const { actingTurn } = await import('./paid.mjs');
		const r = await actingTurn({
			system: prep.system,
			user: prep.user,
			tools: armTools(arm.tools, w, { profile: prep.profile, project: prep.project })
		});
		const flat = r.rounds.flatMap((x) => x.calls);
		const promptChars = prep.system.length + prep.toolChars + prep.user.length;
		let sentChars = 0;
		let carried = 0;
		for (let pass = 0; pass <= r.rounds.length; pass += 1) {
			sentChars += promptChars + carried;
			if (pass < r.rounds.length) carried += r.rounds[pass].resultChars;
		}
		const out = {
			key,
			arm: arm.id,
			scenario: scenario.id,
			rep,
			model: 'deepseek/deepseek-v4-flash',
			answer: r.answer,
			grade: grade(scenario, r.answer),
			rounds: r.rounds.length,
			toolCalls: flat.length,
			toolErrors: flat.filter((t) => t.isError).length,
			readChars: flat.reduce((n, t) => n + t.chars, 0),
			calls: r.rounds.map((x) =>
				x.calls.map(
					(c) =>
						`${c.tool}(${Object.entries(c.args ?? {})
							.map(([k, v]) => `${k}=${String(v).slice(0, 40)}`)
							.join(', ')})`
				)
			),
			promptChars,
			systemChars: prep.system.length,
			toolSchemaChars: prep.toolChars,
			toolCount: prep.toolCount,
			sectionChars: prep.sectionChars,
			sentChars,
			usage: {
				input: r.usage.promptTokens,
				cacheWrite: 0,
				cacheRead: r.usage.cachedTokens,
				output: r.usage.completionTokens,
				usd: r.usage.usd,
				passes: r.usage.passes
			},
			ms: Date.now() - started,
			stop: r.stop,
			scout: prep.scout
				? {
						opened: prep.scout.opened,
						picks: prep.scout.picks,
						blockChars: prep.scout.block.length
					}
				: null,
			stderr: ''
		};
		writeFileSync(file, JSON.stringify(out, null, 1));
		return out;
	}
	const { events, result, err } = await runClaude({
		prompt: prep.user,
		system: prep.system,
		model,
		extra: [
			'--mcp-config',
			cfg,
			'--strict-mcp-config',
			'--allowedTools',
			'mcp__buildos',
			'--max-turns',
			'16'
		]
	});
	// Passes: one per model response. A response may carry several tool calls (one round).
	const rounds = [];
	for (const e of events) {
		if (e.type === 'assistant') {
			const calls = (e.message?.content ?? []).filter((c) => c.type === 'tool_use');
			if (calls.length)
				rounds.push({
					calls: calls.map((c) => ({
						tool: c.name.replace('mcp__buildos__', ''),
						args: c.input
					})),
					resultChars: 0
				});
		}
		if (e.type === 'user' && rounds.length) {
			for (const c of e.message?.content ?? []) {
				if (c.type !== 'tool_result') continue;
				const text = Array.isArray(c.content)
					? c.content.map((x) => x.text ?? '').join('')
					: String(c.content ?? '');
				rounds[rounds.length - 1].resultChars += text.length;
			}
		}
	}
	// The same response can be streamed as several assistant events (one per content block): merge neighbours with no results between.
	const merged = [];
	for (const r of rounds) {
		const last = merged[merged.length - 1];
		if (last && last.resultChars === 0)
			(last.calls.push(...r.calls), (last.resultChars += r.resultChars));
		else merged.push({ ...r, calls: [...r.calls] });
	}
	const toolLog = existsSync(log)
		? readFileSync(log, 'utf8')
				.trim()
				.split('\n')
				.filter(Boolean)
				.map((l) => JSON.parse(l))
		: [];
	const answer = String(result?.result ?? '');
	const promptChars = prep.system.length + prep.toolChars + prep.user.length;
	// Characters the model is sent over the whole turn: the prompt once per pass, plus every earlier result again.
	let sentChars = 0;
	let carried = 0;
	for (let pass = 0; pass <= merged.length; pass += 1) {
		sentChars += promptChars + carried;
		if (pass < merged.length) carried += merged[pass].resultChars;
	}
	const out = {
		key,
		arm: arm.id,
		scenario: scenario.id,
		rep,
		model,
		answer,
		grade: grade(scenario, answer),
		rounds: merged.length,
		toolCalls: toolLog.length,
		toolErrors: toolLog.filter((t) => t.isError).length,
		readChars: toolLog.reduce((n, t) => n + t.chars, 0),
		calls: merged.map((r) =>
			r.calls.map(
				(c) =>
					`${c.tool}(${Object.entries(c.args ?? {})
						.map(([k, v]) => `${k}=${String(v).slice(0, 40)}`)
						.join(', ')})`
			)
		),
		promptChars,
		systemChars: prep.system.length,
		toolSchemaChars: prep.toolChars,
		toolCount: prep.toolCount,
		sectionChars: prep.sectionChars,
		sentChars,
		usage: result?.usage
			? {
					input: result.usage.input_tokens,
					cacheWrite: result.usage.cache_creation_input_tokens,
					cacheRead: result.usage.cache_read_input_tokens,
					output: result.usage.output_tokens
				}
			: null,
		ms: Date.now() - started,
		stop: result?.subtype ?? 'no_result',
		scout: prep.scout
			? {
					opened: prep.scout.opened,
					picks: prep.scout.picks,
					blockChars: prep.scout.block.length
				}
			: null,
		stderr: err.slice(0, 300)
	};
	writeFileSync(file, JSON.stringify(out, null, 1));
	return out;
}

const jobs = [];
for (let rep = 1; rep <= reps; rep += 1)
	for (const scenario of SCENARIOS.filter((s) => scenarioIds.includes(s.id)))
		for (const arm of ARMS.filter((a) => armIds.includes(a.id)))
			jobs.push({ scenario, arm, rep });

if (process.argv.includes('--dry')) {
	for (const { scenario, arm } of jobs) {
		const prep = await prepare(scenario, { ...arm, scout: false });
		console.log(
			`${arm.id.padEnd(12)} ${scenario.id} system ${prep.system.length} tools ${prep.toolCount}/${prep.toolChars}`
		);
	}
	process.exit(0);
}

// Scouts first, one at a time, so the cache is complete before the fan-out.
for (const policy of new Set(
	jobs.filter((j) => j.arm.scout).map((j) => (j.arm.scout === 'strict' ? 'strict' : 'safe'))
))
	for (const s of SCENARIOS.filter((x) => scenarioIds.includes(x.id)))
		await scoutFor(w, s, policy);

let done = 0;
const queue = [...jobs];
await Promise.all(
	Array.from({ length: concurrency }, async () => {
		while (queue.length) {
			const job = queue.shift();
			const r = await runOne(job.scenario, job.arm, job.rep);
			done += 1;
			console.log(
				`[${done}/${jobs.length}] ${r.key.padEnd(28)} ${r.grade.correct ? 'OK  ' : 'MISS'} ${r.grade.hit}/${r.grade.of}  rounds ${r.rounds} calls ${r.toolCalls} read ${r.readChars} ${r.stop === 'success' ? '' : r.stop}`
			);
		}
	})
);
