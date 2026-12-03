// apps/worker/scripts/link-filer-eval/replay.ts
// Free: score saved results and pick the auto-file bar (no model calls).
//
//   pnpm --filter @buildos/worker exec tsx scripts/link-filer-eval/replay.ts [--results results.json]
//
// Writes docs/research/jev-link-filer-2026-12/out/report.md.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	aimQuestionKey,
	decideHome,
	homeQuestionKey,
	LINK_FILER_POLICY,
	rankOptions,
	type LinkFilerThresholds
} from '@buildos/shared-agent-ops/ontology/link-filer';
import type { EvalCase } from './build-cases';
import type { EvalResult } from './harness';
import { arg, ensureOutDir } from './env';

type Scored = {
	c: EvalCase;
	r: EvalResult;
	top: { id: string | null; p: number };
	second: { id: string | null; p: number };
	pNone: number;
};

const pct = (n: number, d: number) =>
	d === 0 ? 'n/a' : `${Math.round((100 * n) / d)}% (${n}/${d})`;

function score(c: EvalCase, r: EvalResult): Scored | null {
	const q = homeQuestionKey({ key: 'i1' });
	const probabilities = r.probabilities[q];
	const options = c.request.options[q];
	if (!r.ok || !probabilities || !options) return null;
	const ranked = rankOptions(probabilities, options);
	const entry = (i: number) => ({ id: ranked[i]?.target?.id ?? null, p: ranked[i]?.p ?? 0 });
	return { c, r, top: entry(0), second: entry(1), pNone: probabilities.none ?? 0 };
}

/**
 * True when `id` sits inside the true home's branch (a plan or milestone under the goal the item
 * is filed under today). The ideal structure prefers the most specific home, and many items are
 * filed straight under a goal only because older create forms offered nothing else.
 */
function insideTrueHome(s: Scored, id: string | null): boolean {
	if (id === null || !s.c.expectedHomeId || id === s.c.expectedHomeId) return false;
	const options = s.c.request.options.home_i1 ?? {};
	const keyOf = new Map(Object.entries(options).map(([key, target]) => [target?.id, key]));
	const under = new Map(
		s.c.request.state.homes.map((home) => [
			String(home.key),
			(home.under as string | undefined) ?? null
		])
	);
	const targetKey = keyOf.get(s.c.expectedHomeId);
	let key: string | null | undefined = keyOf.get(id);
	const seen = new Set<string>();
	while (key && !seen.has(key)) {
		seen.add(key);
		key = under.get(key) ?? null;
		if (key && key === targetKey) return true;
	}
	return false;
}

/** A filing is right when it is the true home (strict) or the true home or an ancestor (lenient). */
const strictRight = (s: Scored, id: string | null) =>
	id !== null && (id === s.c.expectedHomeId || insideTrueHome(s, id));
const lenientRight = (s: Scored, id: string | null) =>
	strictRight(s, id) || (id !== null && s.c.acceptableHomeIds.includes(id));

function filed(s: Scored, t: LinkFilerThresholds) {
	const q = homeQuestionKey({ key: 'i1' });
	const outcome = decideHome({
		probabilities: s.r.probabilities[q]!,
		options: s.c.request.options[q]!,
		thresholds: t
	});
	return outcome.kind === 'file' ? outcome.target.id : null;
}

function main() {
	const out = ensureOutDir();
	const cases = JSON.parse(readFileSync(join(out, 'cases.json'), 'utf8')) as EvalCase[];
	const results = JSON.parse(
		readFileSync(join(out, arg('results', 'results.json')), 'utf8')
	) as EvalResult[];
	const byId = new Map(cases.map((c) => [c.id, c]));
	const scored = results
		.map((r) => (byId.get(r.caseId) ? score(byId.get(r.caseId)!, r) : null))
		.filter((s): s is Scored => s !== null);
	const failed = results.filter((r) => !r.ok);
	const hidden = scored.filter((s) => s.c.type === 'hidden');
	const loose = scored.filter((s) => s.c.type !== 'hidden');
	const lines: string[] = ['# Link filer eval report', ''];
	const push = (line = '') => lines.push(line);

	push(
		`Cases scored: ${scored.length} (${failed.length} calls failed: ${[...new Set(failed.map((f) => f.error))].join(', ') || 'none'})`
	);
	const cost = results.reduce((a, r) => a + (r.costUsd ?? 0), 0);
	const ms = results.map((r) => r.durationMs).sort((a, b) => a - b);
	push(
		`Cost: $${cost.toFixed(4)} total; latency p50 ${ms[Math.floor(ms.length / 2)] ?? 0} ms, p95 ${ms[Math.floor(ms.length * 0.95)] ?? 0} ms`
	);
	push();

	push('## Where does it belong? (hidden-home cases)');
	for (const [label, group] of [
		['All', hidden],
		["Owner's projects", hidden.filter((s) => s.c.source === 'owner')],
		['Example projects', hidden.filter((s) => s.c.source === 'example')],
		['Tasks', hidden.filter((s) => s.c.itemKind === 'task')],
		['Plans', hidden.filter((s) => s.c.itemKind === 'plan')],
		['Milestones', hidden.filter((s) => s.c.itemKind === 'milestone')]
	] as const) {
		push(
			`- ${label}: top answer right (same home or a more specific one inside it) ${pct(group.filter((s) => strictRight(s, s.top.id)).length, group.length)}; right or its parent ${pct(group.filter((s) => lenientRight(s, s.top.id)).length, group.length)}; right home in top 2 ${pct(group.filter((s) => strictRight(s, s.top.id) || strictRight(s, s.second.id)).length, group.length)}; said none ${pct(group.filter((s) => s.top.id === null).length, group.length)}`
		);
	}
	push();
	push('## Should stay loose');
	for (const type of ['branch_removed', 'workspace'] as const) {
		const group = loose.filter((s) => s.c.type === type);
		push(
			`- ${type}: answered none ${pct(group.filter((s) => s.top.id === null).length, group.length)}; would be auto-filed (current bars) ${pct(group.filter((s) => filed(s, LINK_FILER_POLICY.thresholds) !== null).length, group.length)}`
		);
	}
	push();

	push('## Auto-file bar (precision counts every loose case filed as wrong)');
	const sweep: Array<{
		t: LinkFilerThresholds;
		strictPrec: number;
		lenientPrec: number;
		coverage: number;
		n: number;
	}> = [];
	for (const fileTop of [0.5, 0.6, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95]) {
		for (const fileLead of [0, 0.1, 0.2, 0.3, 0.4, 0.5]) {
			for (const fileNoneMax of [0.05, 0.1, 0.15, 0.2, 0.3, 1]) {
				const t = {
					...LINK_FILER_POLICY.thresholds,
					fileTop,
					fileLead,
					fileNoneMax,
					fileTopGoal: Math.max(LINK_FILER_POLICY.thresholds.fileTopGoal ?? 0, fileTop)
				};
				const filings = scored
					.map((s) => ({ s, id: filed(s, t) }))
					.filter((f) => f.id !== null);
				const n = filings.length;
				if (n === 0) continue;
				sweep.push({
					t,
					n,
					strictPrec: filings.filter((f) => strictRight(f.s, f.id)).length / n,
					lenientPrec: filings.filter((f) => lenientRight(f.s, f.id)).length / n,
					coverage:
						filings.filter((f) => f.s.c.type === 'hidden').length /
						Math.max(hidden.length, 1)
				});
			}
		}
	}
	const best = (key: 'strictPrec' | 'lenientPrec') =>
		sweep
			.filter((x) => x[key] >= 0.95)
			.sort((a, b) => b.coverage - a.coverage || b[key] - a[key])[0];
	for (const key of ['strictPrec', 'lenientPrec'] as const) {
		const b = best(key);
		push(
			b
				? `- Best bar at ≥95% ${key === 'strictPrec' ? 'exact' : 'exact-or-parent'} precision: top ≥ ${b.t.fileTop}, lead ≥ ${b.t.fileLead}, none ≤ ${b.t.fileNoneMax} → files ${Math.round(b.coverage * 100)}% of filed-able items (${b.n} filings, exact ${Math.round(b.strictPrec * 100)}%, exact-or-parent ${Math.round(b.lenientPrec * 100)}%)`
				: `- No bar reaches 95% ${key} precision: ship suggestions only.`
		);
	}
	const v1 = sweep.find(
		(x) =>
			x.t.fileTop === LINK_FILER_POLICY.thresholds.fileTop &&
			x.t.fileLead === LINK_FILER_POLICY.thresholds.fileLead &&
			x.t.fileNoneMax === LINK_FILER_POLICY.thresholds.fileNoneMax
	);
	if (v1) {
		push(
			`- Current bar (${LINK_FILER_POLICY.version}): files ${Math.round(v1.coverage * 100)}%, exact ${Math.round(v1.strictPrec * 100)}%, exact-or-parent ${Math.round(v1.lenientPrec * 100)}%`
		);
	}
	push();

	push('## How sure it was vs how often it was right (top answer, hidden cases)');
	for (const [lo, hi] of [
		[0, 0.5],
		[0.5, 0.7],
		[0.7, 0.8],
		[0.8, 0.9],
		[0.9, 1.01]
	] as const) {
		const bin = hidden.filter((s) => s.top.p >= lo && s.top.p < hi);
		push(
			`- ${lo.toFixed(1)}–${Math.min(hi, 1).toFixed(1)}: right ${pct(bin.filter((s) => strictRight(s, s.top.id)).length, bin.length)}`
		);
	}
	push();

	push('## Aims at milestone (tasks that really aim at one)');
	const aimCases = hidden.filter(
		(s) => s.c.expectedAimIds.length > 0 && s.r.probabilities[aimQuestionKey({ key: 'i1' })]
	);
	const aimRight = aimCases.filter((s) => {
		const q = aimQuestionKey({ key: 'i1' });
		const top = rankOptions(s.r.probabilities[q]!, s.c.request.options[q]!)[0];
		return top?.target && s.c.expectedAimIds.includes(top.target.id);
	});
	push(`- Top answer is a milestone it really aims at: ${pct(aimRight.length, aimCases.length)}`);

	const report = lines.join('\n');
	writeFileSync(join(out, 'report.md'), report);
	console.log(report);
}

main();
