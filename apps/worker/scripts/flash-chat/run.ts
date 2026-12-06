import { mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'dotenv';
import { readProductionActingModel } from '../../../../scripts/agentic/preflight';
import { arms, maxRounds, priceCeiling, provider, repeats, runCase } from './compare';
import { scenarios, tools } from './fixture';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
type Result = Awaited<ReturnType<typeof runCase>> & { repetition: number };

async function preflight() {
	const currentModel = readProductionActingModel(root);
	if (currentModel !== arms[0].model)
		throw new Error(
			`Production now requests ${currentModel}. Update the baseline before comparing.`
		);
	if (tools.length !== 3)
		throw new Error('The worker tool catalog changed. Check the fixture tools.');
	const response = await fetch('https://openrouter.ai/api/v1/endpoints/zdr', {
		signal: AbortSignal.timeout(20_000)
	});
	if (!response.ok) throw new Error(`OpenRouter ZDR catalog HTTP ${response.status}`);
	const { data } = (await response.json()) as {
		data: {
			model_id: string;
			name: string;
			tag: string;
			status: number;
			pricing: { prompt: string; completion: string };
			supported_parameters: string[];
		}[];
	};
	for (const arm of arms) {
		const endpoint = data.find(
			(e) => e.model_id === arm.model && e.tag === provider && e.status === 0
		);
		if (
			!endpoint ||
			!endpoint.name.endsWith(' | ' + arm.canonical) ||
			!['tools', 'tool_choice'].every((p) => endpoint.supported_parameters.includes(p))
		)
			throw new Error(
				`Missing expected snapshot or active ZDR tool endpoint for ${arm.model}`
			);
		const input = Number(endpoint.pricing.prompt) * 1e6;
		const output = Number(endpoint.pricing.completion) * 1e6;
		if (!(input <= priceCeiling.prompt && output <= priceCeiling.completion))
			throw new Error('Endpoint exceeds the comparison price ceiling');
		console.log(
			`${arm.model} on ${provider}: $${input.toFixed(3)} input / $${output.toFixed(3)} output per million tokens`
		);
	}
	console.log(
		`${scenarios.length} cases × ${repeats} repetitions × 2 models. At most ${maxRounds} provider calls per user message. All writes are in memory.`
	);
}

function summarize(rows: Result[]) {
	return arms.map(({ model }) => {
		const results = rows.filter((row) => row.model === model);
		const passed = results.filter((row) => row.passed).length;
		const costs = results.map((row) => row.costUsd);
		const usd =
			costs.length > 0 && costs.every((c): c is number => c !== null)
				? costs.reduce((a, b) => a + b, 0)
				: null;
		const durations = results.map((row) => row.ms).sort((a, b) => a - b);
		return {
			model,
			passed,
			cases: results.length,
			requests: results.reduce((n, row) => n + row.requests, 0),
			p50Ms: durations[Math.ceil(durations.length * 0.5) - 1],
			p95Ms: durations[Math.ceil(durations.length * 0.95) - 1],
			costUsd: usd,
			costPerPassedCaseUsd: usd !== null && passed ? usd / passed : null
		};
	});
}

function pairedReport(rows: Result[]) {
	const lines = [
		'# DeepSeek Flash chat comparison',
		'',
		'Both arms used DeepInfra FP8. The automatic score covers the required reads, saved edits, completed reply and serving-model receipt. Review answer quality against each case below.',
		'',
		'| Model | Cases passed | Requests | Median case | P95 case | Total USD | USD per passed case |',
		'| --- | ---: | ---: | ---: | ---: | ---: | ---: |'
	];
	for (const s of summarize(rows)) {
		lines.push(
			`| ${s.model} | ${s.passed}/${s.cases} | ${s.requests} | ${s.p50Ms} ms | ${s.p95Ms} ms | ${s.costUsd?.toFixed(5) ?? 'unknown'} | ${s.costPerPassedCaseUsd?.toFixed(5) ?? 'unknown'} |`
		);
	}
	for (const scenario of scenarios) {
		lines.push(
			'',
			'## ' + scenario.id,
			'',
			...scenario.messages.map((s) => '> ' + s),
			'',
			scenario.review
		);
		for (let repetition = 1; repetition <= repeats; repetition++) {
			lines.push('', `### Repetition ${repetition}`);
			for (const row of rows.filter(
				(r) => r.scenario === scenario.id && r.repetition === repetition
			)) {
				lines.push(
					'',
					`**${row.model}** · ${row.passed ? 'passed' : 'failed'} · ${row.ms} ms · ${row.requests} requests`,
					''
				);
				for (const answer of [...row.answers, ...row.failures])
					lines.push(...answer.split('\n').map((line) => '    ' + line), '');
			}
		}
	}
	return lines.join('\n') + '\n';
}

async function main() {
	const flags = process.argv.slice(2);
	if (
		flags.length > 1 ||
		flags.some((flag) => !['--preflight-only', '--run-paid'].includes(flag))
	)
		throw new Error('Use --preflight-only or --run-paid.');
	await preflight();
	if (flags[0] !== '--run-paid') return;
	const apiKey =
		process.env.PRIVATE_OPENROUTER_API_KEY?.trim() ||
		parse(readFileSync(join(root, 'apps/worker/.env'))).PRIVATE_OPENROUTER_API_KEY?.trim();
	if (!apiKey) throw new Error('Missing PRIVATE_OPENROUTER_API_KEY');
	const directory = mkdtempSync(join(tmpdir(), 'buildos-flash-chat-'));
	const output = join(directory, 'comparison.json');
	console.log(`Saving paired results to ${output}`);
	const rows: Result[] = [];
	const startedAt = new Date().toISOString();
	function save(complete: boolean) {
		writeFileSync(
			output + '.tmp',
			JSON.stringify(
				{ startedAt, complete, provider, repeats, results: rows, summary: summarize(rows) },
				null,
				2
			)
		);
		renameSync(output + '.tmp', output);
	}
	save(false);
	for (let repetition = 1; repetition <= repeats; repetition++) {
		for (const [index, scenario] of scenarios.entries()) {
			const order = (index + repetition) % 2 === 1 ? arms : [...arms].reverse();
			for (const arm of order) {
				const row = await runCase(arm, scenario, apiKey);
				rows.push({ ...row, repetition });
				save(false);
				console.log(
					`${scenario.id} #${repetition} · ${arm.model} · ${row.passed ? 'pass' : row.failures.join(', ')} · ${row.ms} ms`
				);
			}
		}
	}
	save(true);
	const report = join(directory, 'comparison.md');
	writeFileSync(report, pairedReport(rows));
	console.table(summarize(rows));
	console.log(`Review paired answers in ${report} and per-request receipts in ${output}`);
	if (rows.some((r) => !r.passed)) process.exitCode = 1;
}

main().catch((error) => {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
});
