// docs/research/chat-hierarchy-bench-2026-12-05/bench/summarize-multi.mjs
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { CONVS, CARRY_ARMS } from './multi.mjs';
const tag = process.argv[2] ?? 'multi-haiku';
const dir = new URL(`./results/${tag}/`, import.meta.url).pathname;
const chains = readdirSync(dir)
	.filter((f) => f.endsWith('.json'))
	.map((f) => JSON.parse(readFileSync(dir + f, 'utf8')));
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const turnsOf = (arm, conv) =>
	chains
		.filter((c) => c.arm === arm && (!conv || c.conv === conv))
		.flatMap((c) => c.turns.map((t) => ({ ...t, conv: c.conv })));
const table = CARRY_ARMS.map((a) => {
	const ts = turnsOf(a.id);
	const follow = ts.filter((t) => t.turn > 1);
	return {
		arm: a.id,
		turns: ts.length,
		correct: ts.filter((t) => t.grade.correct).length,
		lookupsPerTurn: +mean(ts.map((t) => t.lookups)).toFixed(2),
		followUpLookups: +mean(follow.map((t) => t.lookups)).toFixed(2),
		refetched: ts.reduce((n, t) => n + t.refetched, 0),
		carryChars: Math.round(mean(follow.map((t) => t.carryChars))),
		pickedFull: +mean(follow.map((t) => t.pickedFull)).toFixed(1),
		promptChars: Math.round(mean(follow.map((t) => t.promptChars))),
		sentChars: Math.round(mean(follow.map((t) => t.sentChars)))
	};
});
console.table(table);
const grid = CONVS.map((c) => ({
	conv: `${c.id} ${c.title}`.slice(0, 46),
	...Object.fromEntries(
		CARRY_ARMS.map((a) => [
			a.id,
			turnsOf(a.id, c.id)
				.map((t) => (t.grade.correct ? '' : 'x') + t.lookups)
				.join(' ')
		])
	)
}));
console.log('Lookups per message, in order (x = missed a fact):');
console.table(grid);
writeFileSync(
	new URL(`./summary-${tag}.json`, import.meta.url).pathname,
	JSON.stringify({ table, grid, chains }, null, 1)
);
