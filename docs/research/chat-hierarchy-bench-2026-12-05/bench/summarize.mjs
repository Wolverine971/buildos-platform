// docs/research/chat-hierarchy-bench-2026-12-05/bench/summarize.mjs
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { SCENARIOS, ARMS } from './scenarios.mjs';
const tag = process.argv[2] ?? 'haiku';
const dir = new URL(`./results/${tag}/`, import.meta.url).pathname;
const runs = readdirSync(dir)
	.filter((f) => f.endsWith('.json'))
	.map((f) => JSON.parse(readFileSync(dir + f, 'utf8')));
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const by = (arm, sid) => runs.filter((r) => r.arm === arm && (!sid || r.scenario === sid));
const table = ARMS.map((a) => {
	const rs = by(a.id);
	return {
		arm: a.id,
		n: rs.length,
		correct: rs.filter((r) => r.grade.correct).length,
		rounds: +mean(rs.map((r) => r.rounds)).toFixed(2),
		calls: +mean(rs.map((r) => r.toolCalls)).toFixed(2),
		readChars: Math.round(mean(rs.map((r) => r.readChars))),
		promptChars: Math.round(mean(rs.map((r) => r.promptChars))),
		sentChars: Math.round(mean(rs.map((r) => r.sentChars))),
		zeroLookups: rs.filter((r) => r.rounds === 0).length,
		errors: rs.reduce((n, r) => n + r.toolErrors, 0),
		secs: +(mean(rs.map((r) => r.ms)) / 1000).toFixed(1),
		haikuTokens: Math.round(
			mean(
				rs.map((r) =>
					r.usage ? r.usage.input + r.usage.cacheWrite + r.usage.cacheRead : 0
				)
			)
		)
	};
});
console.table(table);
console.log('\nRounds per question (mean of reps):');
const grid = SCENARIOS.map((s) => ({
	q: s.id,
	move: s.move.slice(0, 44),
	...Object.fromEntries(
		ARMS.map((a) => [a.id, +mean(by(a.id, s.id).map((r) => r.rounds)).toFixed(1)])
	)
}));
console.table(grid);
console.log('\nChars read per question (mean):');
console.table(
	SCENARIOS.map((s) => ({
		q: s.id,
		...Object.fromEntries(
			ARMS.map((a) => [a.id, Math.round(mean(by(a.id, s.id).map((r) => r.readChars)))])
		)
	}))
);
writeFileSync(
	new URL(`./summary-${tag}.json`, import.meta.url).pathname,
	JSON.stringify(
		{
			table,
			grid,
			runs: runs.map(({ answer, stderr, ...r }) => ({ ...r, answer: answer.slice(0, 1200) }))
		},
		null,
		1
	)
);
