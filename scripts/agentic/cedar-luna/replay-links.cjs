// Offline only. Run today's final-answer guard on both arms of a recorded Cedar House run.
// The synthetic database is the scoring oracle and is never passed to the worker.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { join } = require('node:path');
const { links } = require('./compare.cjs');
const {
	groundAssistantRecordLinks
} = require('../../../apps/worker/src/workers/agentic-chat/provider/record-links.ts');
const [dir, source = 'live', destination = 'links'] = process.argv.slice(2);
assert(dir && source !== destination);
const read = (name) => JSON.parse(fs.readFileSync(join(dir, name), 'utf8'));
const run = read(source + '/results.json');
const changes = [];
const totals = {};
for (const arm of ['old', 'new']) {
	const scenarios = read(arm + '/cedar.json');
	const stats = (totals[arm] = {
		turns: 0,
		valid: 0,
		broken: 0,
		repaired: 0,
		removed: 0,
		remaining: 0
	});
	for (const row of run.turns.filter((r) => r.arm === arm)) {
		const turn = scenarios.find((s) => s.id === row.id).turns[row.idx];
		assert.equal(turn.message, row.message);
		assert.equal(row.calls.length, row.results.length);
		const sources = {
			contextPayload: turn.admission.artifact.prepared.contextPayload,
			executions: row.calls.map((toolCall, i) => {
				const result = row.results[i];
				assert.equal(result.tool_call_id, toolCall.id);
				assert.equal(result.tool_name, toolCall.function.name);
				return { toolCall, result };
			})
		};
		const answer = groundAssistantRecordLinks(row.answer, sources);
		assert.equal(
			groundAssistantRecordLinks(answer, sources),
			answer,
			'Guard must be idempotent'
		);
		const before = links(row);
		const after = links({ ...row, answer });
		const added = [...after.hrefs];
		for (const url of before.hrefs) {
			if (before.missing.includes(url)) continue;
			const index = added.indexOf(url);
			assert(index >= 0, 'Dropped a valid link in ' + row.runId + ' ' + url);
			added.splice(index, 1);
			stats.valid++;
		}
		stats.turns++;
		stats.broken += before.missing.length;
		stats.repaired += added.length - after.missing.length;
		stats.removed += before.hrefs.length - after.hrefs.length;
		stats.remaining += after.missing.length;
		if (row.answer !== answer) {
			changes.push({ arm, rep: row.rep, number: row.number, idx: row.idx, before, after });
			row.answer = answer;
		}
	}
}
console.table(totals);
const out = join(dir, destination);
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(
	join(out, 'results.json'),
	JSON.stringify({ ...run, linkAudit: { totals, changes } }),
	{
		flag: 'wx',
		mode: 0o600
	}
);
