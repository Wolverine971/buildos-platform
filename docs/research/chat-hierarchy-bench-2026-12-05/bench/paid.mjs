// docs/research/chat-hierarchy-bench-2026-12-05/bench/paid.mjs
// PAID driver (needs DJ's OK for every run): the production chat model and the real Jev,
// through OpenRouter, with production's provider routing. Reads the key from
// apps/worker/.env and never prints it. Every call is added to a spend ledger, and the
// driver refuses to start a call once the ledger passes BENCH_SPEND_CAP_USD (default 2.5).
import { readFileSync, existsSync, writeFileSync } from 'node:fs';

const HERE = new URL('.', import.meta.url).pathname;
const LEDGER = `${HERE}paid-ledger.json`;
const CAP = Number(process.env.BENCH_SPEND_CAP_USD ?? '2.5');
// The 2026-12-05 run used this. Production's chat model that day was deepseek/deepseek-v4.1-flash
// (AGENTIC_CHAT_OPENROUTER_MODEL on Railway): check that value before a rerun, or set BENCH_ACTING_MODEL.
export const ACTING_MODEL = process.env.BENCH_ACTING_MODEL ?? 'deepseek/deepseek-v4-flash';
export const JEV_MODEL = 'typesafe/jev-1.13';
// apps/worker/src/workers/agentic-chat/host/config.ts and packages/smart-llm (2026-12-05).
const ACTING_PROVIDER = {
	allow_fallbacks: true,
	order: ['relace', 'parasail', 'deepinfra', 'fireworks', 'venice'],
	ignore: ['siliconflow', 'mancer', 'wafer', 'digitalocean'],
	data_collection: 'deny',
	zdr: true
};
const JEV_PROVIDER = { allow_fallbacks: false, data_collection: 'deny', zdr: true };

let cachedKey = null;
function key() {
	if (cachedKey) return cachedKey;
	const env = readFileSync(new URL('../../../../apps/worker/.env', import.meta.url), 'utf8');
	const line = env.split('\n').find((l) => l.startsWith('PRIVATE_OPENROUTER_API_KEY='));
	if (!line) throw new Error('PRIVATE_OPENROUTER_API_KEY is not set in apps/worker/.env');
	cachedKey = line
		.slice(line.indexOf('=') + 1)
		.trim()
		.replace(/^["']|["']$/g, '');
	return cachedKey;
}

const ledger = existsSync(LEDGER)
	? JSON.parse(readFileSync(LEDGER, 'utf8'))
	: {
			usd: 0,
			calls: 0,
			acting: { calls: 0, usd: 0, promptTokens: 0, completionTokens: 0 },
			jev: { calls: 0, usd: 0, promptTokens: 0, ms: [] }
		};
export const spent = () => ledger.usd;
function charge(kind, usd, usage, ms) {
	ledger.usd += usd;
	ledger.calls += 1;
	ledger[kind].calls += 1;
	ledger[kind].usd += usd;
	ledger[kind].promptTokens += usage?.prompt_tokens ?? 0;
	if (kind === 'acting') ledger.acting.completionTokens += usage?.completion_tokens ?? 0;
	if (kind === 'jev' && ms != null) ledger.jev.ms.push(ms);
	writeFileSync(LEDGER, JSON.stringify(ledger));
}
function guard() {
	if (ledger.usd >= CAP)
		throw new Error(`Spend cap reached: $${ledger.usd.toFixed(3)} of $${CAP}. Stopping.`);
}

async function post(url, body, timeoutMs) {
	for (let attempt = 0; attempt < 3; attempt += 1) {
		try {
			const res = await fetch(url, {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${key()}`,
					'Content-Type': 'application/json',
					'X-Title': 'BuildOS hierarchy bench'
				},
				body: JSON.stringify(body),
				signal: AbortSignal.timeout(timeoutMs)
			});
			if (res.status === 429 || res.status >= 500) {
				await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
				continue;
			}
			const json = await res.json();
			if (!res.ok)
				throw new Error(`OpenRouter ${res.status}: ${JSON.stringify(json).slice(0, 300)}`);
			return json;
		} catch (error) {
			if (attempt === 2) throw error;
			await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
		}
	}
	throw new Error('OpenRouter did not answer after 3 tries');
}

export async function balance() {
	const res = await fetch('https://openrouter.ai/api/v1/credits', {
		headers: { Authorization: `Bearer ${key()}` }
	});
	const json = await res.json();
	return json?.data
		? {
				total: json.data.total_credits,
				used: json.data.total_usage,
				left: json.data.total_credits - json.data.total_usage
			}
		: null;
}

/**
 * One chat turn on the production model. tools: [{ name, description, inputSchema, run }].
 * Returns the answer, every lookup in order (grouped by pass), and real token use and cost.
 */
export async function actingTurn({ system, user, tools, maxRounds = 12 }) {
	const byName = new Map(tools.map((t) => [t.name, t]));
	const toolDefs = tools.map((t) => ({
		type: 'function',
		function: { name: t.name, description: t.description, parameters: t.inputSchema }
	}));
	const messages = [
		{ role: 'system', content: system },
		{ role: 'user', content: user }
	];
	const rounds = [];
	const usage = { promptTokens: 0, completionTokens: 0, cachedTokens: 0, usd: 0, passes: 0 };
	let answer = '';
	let stop = 'success';
	for (let round = 0; round <= maxRounds; round += 1) {
		guard();
		const json = await post(
			'https://openrouter.ai/api/v1/chat/completions',
			{
				model: ACTING_MODEL,
				messages,
				tools: toolDefs,
				temperature: 0.7,
				max_tokens: 12_000,
				provider: ACTING_PROVIDER,
				usage: { include: true }
			},
			180_000
		);
		const u = json.usage ?? {};
		usage.promptTokens += u.prompt_tokens ?? 0;
		usage.completionTokens += u.completion_tokens ?? 0;
		usage.cachedTokens += u.prompt_tokens_details?.cached_tokens ?? 0;
		usage.usd += Number(u.cost ?? 0);
		usage.passes += 1;
		charge('acting', Number(u.cost ?? 0), u);
		const message = json.choices?.[0]?.message;
		if (!message) {
			stop = 'no_message';
			break;
		}
		const calls = message.tool_calls ?? [];
		if (!calls.length) {
			answer = String(message.content ?? '');
			break;
		}
		messages.push({ role: 'assistant', content: message.content ?? '', tool_calls: calls });
		const thisRound = { calls: [], resultChars: 0 };
		for (const call of calls) {
			let args = {};
			let text;
			let isError = false;
			try {
				args = JSON.parse(call.function?.arguments || '{}');
				const tool = byName.get(call.function?.name);
				if (!tool) throw new Error(`Unknown tool: ${call.function?.name}`);
				const out = tool.run(args);
				text = typeof out === 'string' ? out : JSON.stringify(out);
			} catch (error) {
				isError = true;
				text = JSON.stringify({
					error: error instanceof Error ? error.message : String(error)
				});
			}
			thisRound.calls.push({ tool: call.function?.name, args, chars: text.length, isError });
			thisRound.resultChars += text.length;
			messages.push({ role: 'tool', tool_call_id: call.id, content: text });
		}
		rounds.push(thisRound);
		if (round === maxRounds) stop = 'max_rounds';
	}
	return { answer, rounds, usage, stop };
}

/** Real Jev: one yes/no probability per candidate, the way the production finder asks. */
export async function jevRank(message, address, candidates, what) {
	if (!candidates.length) return [];
	guard();
	const questions = {};
	candidates.forEach((c, i) => {
		questions[`c${i}`] = {
			type: 'noul',
			instructions: {
				question: `Would reading \`candidates[${i}]\` help answer or act on \`current_request\`?`,
				rules: ['Apply state.policy.', 'Judge relevance to current_request only.']
			}
		};
	});
	const state = {
		policy: [
			`Judge whether the item would materially help a capable assistant answer or act on current_request. Candidates are ${what}.`,
			'Prefer recall: an item that plausibly contains needed facts counts. Items unrelated to the request do not count merely because they exist.',
			'chat_is_at says where the conversation is and what was said just before; use it to resolve words like "this", "that" and "it" in current_request.'
		],
		chat_is_at: address,
		current_request: message,
		candidates: candidates.map((c) => c.card)
	};
	const started = Date.now();
	let json;
	try {
		json = await post(
			'https://openrouter.ai/api/alpha/decisions',
			{ model: JEV_MODEL, state, questions, provider: JEV_PROVIDER },
			12_000
		);
	} catch {
		return candidates.map((c) => ({ ...c, p: 0, failed: true }));
	}
	const ms = Date.now() - started;
	const u = json.usage ?? {};
	charge('jev', Number(u.cost ?? 0), u, ms);
	const answers = json.answers ?? {};
	return candidates
		.map((c, i) => ({ ...c, p: Number(answers[`c${i}`]?.noul ?? 0) }))
		.sort((a, b) => b.p - a.p);
}
