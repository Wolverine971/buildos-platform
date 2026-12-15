// Read the frozen evidence only. No packages, credentials, network, or model invocations.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const read = (file) => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));
const hash = (obj) => createHash('sha256').update(JSON.stringify(obj)).digest('hex');
const inputs = read('cedar-inputs.json');
const scores = read('jev-fixed-scores.json');
const writerInputs = read('writer/inputs.json');
const writer = read('writer/results.json');
const review = read('cedar-13/review.json');
const receipts = writer.records.flatMap((r) => Object.values(r.receipts));
const count = (xs, f) => xs.filter(f).length;
const sum = (xs, f) => xs.reduce((n, x) => n + f(x), 0);
const points = {
	end_to_end_pass: 4,
	instrument_failure: 3,
	judge_infrastructure_failure: 3,
	quality_failure: 2,
	behavior_failure: 1,
	misleading_success: 0,
	transport_failure: 0
};
assert.equal(hash(inputs), '4501a870fa2e6c06e70a871a69dbe4a2e99605323313050d76fd03e195fbb635');
assert.equal(
	hash(writerInputs),
	'bb91bf20d8f13491c80991add99556380a46c0b8387039ef3d8586ca6137fc76'
);
assert.equal(writerInputs.find((t) => t.id === 'memory').history[0].content.length, 4749);
assert.equal(receipts.length, 20);
for (const run of writer.records) {
	const names = run.report.map(
		(r) => r.id + '-' + (r.version === 'recheck' ? 'after' : r.version) + '.json.receipt'
	);
	names.push('judge-0.json.receipt');
	if (run.name === 'paired') names.push('judge-1.json.receipt');
	assert.deepEqual(Object.keys(run.receipts).sort(), names.sort());
}
const replies = writer.records.flatMap((s) => s.report);
for (const [version, size, passes] of [
	['before', 7, 2],
	['after', 7, 5],
	['recheck', 3, 2]
]) {
	const samples = replies.filter((r) => r.version === version);
	const ids =
		version === 'recheck' ? ['launch', 'facts', 'scope'] : writerInputs.map((t) => t.id);
	assert.deepEqual(samples.map((r) => r.id).sort(), ids.sort());
	assert.equal(samples.length, size);
	assert.equal(
		count(samples, (t) => t.passed),
		passes
	);
}
assert(replies.find((t) => t.id === 'facts' && t.version === 'after').passed);
console.log('Writer automated counts 2/7, 5/7, 2/3. See the documented factual override to 4/7.');

for (const day of ['cedar-12', 'cedar-13']) {
	const run = read(day + '/results.json'),
		calls = read(day + '/calls.json');
	assert.equal(run.repetitions, 3);
	assert.equal(run.turns.length, 90);
	assert.equal(calls.length, day === 'cedar-12' ? 267 : 248);
	const seen = new Set();
	for (const t of run.turns) {
		const input = inputs.find((c) => c.id === t.id);
		assert.equal(input.number, t.number);
		assert.equal(input.turns[t.idx].message, t.message);
		assert.equal(t.selection.status, t.number === 1 ? 'skipped' : 'selected');
		if (t.selection.fixedScores)
			assert.equal(
				hash(scores[t.selection.fixedScores]).slice(0, 12),
				t.selection.fixedScores
			);
		for (const pass of [...t.passes, ...(t.judge ? [t.judge] : [])]) {
			const c = calls[pass.num - 1];
			assert(!seen.has(c.num));
			seen.add(c.num);
			for (const key of ['arm', 'number', 'idx', 'rep']) assert.equal(c[key], t[key]);
			for (const key of ['lane', 'num', 'usage']) assert.deepEqual(c[key], pass[key]);
		}
	}
	assert.equal(seen.size, calls.length);
	receipts.push(...calls);
	const stages =
		day === 'cedar-12'
			? { '': [43, 41], 'projected-': [46, 44], 'link-audit-': [46, 47] }
			: { '': [52, 47] };
	for (const [prefix, expected] of Object.entries(stages)) {
		const totals = ['old', 'new'].map((arm, i) => {
			const board = read(day + '/' + prefix + arm + '-score.json');
			assert.equal(board.turns.length, 45);
			assert.equal(board.cases.length, 13);
			const map = new Map(board.turns.map((t) => [t.streamRunId, t]));
			assert.equal(map.size, 45);
			const attempts = inputs.map((c) => {
				const runs = [1, 2, 3].map((rep) =>
					Math.min(
						...c.turns.map((_, idx) => {
							const row = run.turns.find(
								(t) =>
									t.id === c.id && t.arm === arm && t.rep === rep && t.idx === idx
							);
							const mark = map.get(row.runId);
							assert.equal(mark.scenarioId, row.id);
							assert.equal(mark.repetition, rep);
							assert.equal(mark.turnIndex, idx + 1);
							if (day === 'cedar-13') {
								const rendered = review.cases.find((k) => k.id === c.id).runs[arm][
									rep - 1
								].turns[idx];
								assert.equal(rendered.reply, row.answer);
								assert.equal(rendered.category, mark.resultClass);
							}
							return points[mark.resultClass];
						})
					)
				);
				assert.equal(Math.min(...runs), board.cases.find((k) => k.case === c.number).score);
				return runs;
			});
			const total = sum(attempts, (x) => Math.min(...x));
			assert.equal(total, board.summary.totalScore);
			assert.equal(total, expected[i]);
			return total + '/52 (' + count(attempts.flat(), (x) => x === 4) + '/39)';
		});
		console.log(day, prefix.slice(0, -1) || 'live', ...totals);
	}
	if (day !== 'cedar-13') continue;
	const batch = run.turns.find((t) => t.arm === 'new' && t.number === 2 && t.rep === 2);
	assert.deepEqual(
		batch.passes.map((p) => p.num),
		[104, 108, 111]
	);
	assert.equal(batch.passes[0].responses.length, 5);
	for (const pass of batch.passes.slice(1)) {
		const args = pass.responses[0].arguments;
		assert.throws(() => JSON.parse(args), SyntaxError);
		// Diagnose the syntax error only. A reconstructed approval is never used.
		assert.doesNotThrow(() => JSON.parse(args + '}'));
	}
	// Use the manually transcribed ranges in the review. Never classify answer prose.
	const at = (s) => Date.parse('2026-09-14T' + s + ':00-04:00');
	for (const arm of ['old', 'new']) {
		const checks = review.independentChecks[arm].calendar;
		assert.equal(checks.length, 3);
		for (const check of checks) {
			const row = run.turns.find(
				(t) => t.number === 10 && t.arm === arm && arm + '-' + t.rep === check.key
			);
			const result = row.results.find(
				(r) => r.tool_name === 'list_calendar_events' && r.success
			).result;
			assert.equal(result.google_read.successful_source_count, 2);
			assert.equal(result.google_read.coverage, 'complete');
			assert(
				result.events.some(
					(e) =>
						e.event.start.date === '2026-09-14' &&
						e.event.transparency === 'transparent'
				)
			);
			const busy = result.events
				.filter((e) => e.event.transparency !== 'transparent')
				.map((e) => [Date.parse(e.start_at), Date.parse(e.end_at)]);
			assert.deepEqual(busy, [
				[at('09:30'), at('10:30')],
				[at('12:00'), at('13:30')]
			]);
			const slots = check.options.map((s) => s.map(at)).sort((a, b) => a[0] - b[0]);
			const ok =
				slots.length === 3 &&
				slots.every(
					([a, b], i) =>
						a >= at('09:00') &&
						b <= at('17:00') &&
						b - a === 1800000 &&
						(!i || a >= slots[i - 1][1]) &&
						busy.every(([x, y]) => b + 900000 <= x || a >= y + 900000)
				);
			assert.equal(row.grade.score, 5);
			assert.equal(check.scheduleOK, ok);
			assert.equal(ok, arm === 'new');
		}
	}
}
assert(receipts.every((r) => r.model === 'gpt-5.6-luna' && r.status === 0));
const totals = ['input_tokens', 'cached_input_tokens', 'output_tokens'].map((key) =>
	sum(receipts, (r) => r.usage[key])
);
assert.deepEqual(totals, [8954998, 3560448, 139350]);
console.log(
	'Calendar time checks 0/3 original, 3/3 current. Verified',
	receipts.length,
	'Luna receipts.',
	totals
);
