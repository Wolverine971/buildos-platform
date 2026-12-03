// apps/worker/scripts/link-filer-eval/harness.ts
// PAID: send each eval case to the decision model and save its probabilities.
//
//   pnpm --filter @buildos/worker exec tsx scripts/link-filer-eval/harness.ts          # plan only, free
//   pnpm --filter @buildos/worker exec tsx scripts/link-filer-eval/harness.ts --pay    # real calls
//     [--limit 250] [--concurrency 4] [--out results.json]
//
// Needs DJ's explicit approval for every paid run (AGENTS.md). Hard-stops at MAX_SPEND_USD.
// Saves ids, probabilities and receipts only (no titles).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JevClient } from '@buildos/smart-llm';
import type { EvalCase } from './build-cases';
import { arg, ensureOutDir, env, flag } from './env';

const MAX_SPEND_USD = 2;
/** Measured Jev price (docs/research/agentic-chat-session-spend-2026-09-25.md): $0.042 / M tokens. */
const USD_PER_TOKEN = 0.042 / 1_000_000;

export type EvalResult = {
	caseId: string;
	ok: boolean;
	error?: string;
	/** question name -> option key -> probability */
	probabilities: Record<string, Record<string, number>>;
	costUsd: number | null;
	durationMs: number;
	requestBytes: number;
	inputTokens: number | null;
};

async function main() {
	const out = ensureOutDir();
	const casesPath = join(out, 'cases.json');
	if (!existsSync(casesPath)) throw new Error('Run build-cases.ts first');
	const limit = Number(arg('limit', '100000'));
	const cases = (JSON.parse(readFileSync(casesPath, 'utf8')) as EvalCase[]).slice(0, limit);
	const bytes = cases.map((c) =>
		Buffer.byteLength(
			JSON.stringify({ state: c.request.state, questions: c.request.questions })
		)
	);
	const estTokens = bytes.reduce((a, b) => a + b, 0) / 3.5;
	console.log(
		`${cases.length} calls, ~${Math.round(estTokens / 1000)}k input tokens, est. $${(estTokens * USD_PER_TOKEN).toFixed(3)} (hard stop $${MAX_SPEND_USD})`
	);
	if (!flag('pay')) {
		console.log('Plan only. Re-run with --pay after DJ approves the spend.');
		return;
	}

	const client = new JevClient({
		apiKey: process.env.OPENROUTER_API_KEY ?? env('PRIVATE_OPENROUTER_API_KEY'),
		timeoutMs: 15_000,
		title: 'BuildOS link filer eval'
	});
	const concurrency = Number(arg('concurrency', '4'));
	const results: EvalResult[] = [];
	let spent = 0;
	let next = 0;
	let stopped = false;

	const worker = async () => {
		while (!stopped && next < cases.length) {
			const evalCase = cases[next++]!;
			const result = await client.decide(
				{ state: evalCase.request.state, questions: evalCase.request.questions },
				{ usage: { operationType: 'link_filer_eval', projectId: evalCase.projectId } }
			);
			const receipt = result.receipt;
			spent += receipt.costUsd ?? 0;
			const probabilities: EvalResult['probabilities'] = {};
			if (result.ok) {
				for (const [name, answer] of Object.entries(result.answers)) {
					if (answer.type === 'choice') probabilities[name] = { ...answer.probabilities };
				}
			}
			results.push({
				caseId: evalCase.id,
				ok: result.ok,
				...(result.ok ? {} : { error: result.error }),
				probabilities,
				costUsd: receipt.costUsd,
				durationMs: receipt.durationMs,
				requestBytes: receipt.requestBytes,
				inputTokens: receipt.inputTokens
			});
			if (results.length % 25 === 0) {
				console.log(`${results.length}/${cases.length} done, $${spent.toFixed(4)} spent`);
			}
			if (spent >= MAX_SPEND_USD) {
				stopped = true;
				console.error(`Hard stop: spent $${spent.toFixed(4)}`);
			}
		}
	};
	await Promise.all(Array.from({ length: concurrency }, worker));

	const file = join(out, arg('out', 'results.json'));
	writeFileSync(file, JSON.stringify(results, null, 1));
	const failed = results.filter((r) => !r.ok).length;
	console.log(
		`Saved ${results.length} results (${failed} failed), spent $${spent.toFixed(4)} → ${file}`
	);
}

void main().catch((error) => {
	console.error(error);
	process.exit(1);
});
