// Offline repair of the initial December replay's task-row simulator. This cannot
// change provider output or tool evidence. The original snapshots stay available.
const { createRequire } = require('node:module');
const { resolve, join } = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { isDeepStrictEqual } = require('node:util');
const { world } = require('./world.cjs');
const [root, dir, source = 'live', dest = 'projected'] = process.argv.slice(2);
assert(root && dir && source !== dest);
const read = (f) => JSON.parse(fs.readFileSync(join(dir, f), 'utf8'));
const run = read(source + '/results.json');
const log = [];
for (const arm of ['old', 'new']) {
	const load = createRequire(
		resolve(arm === 'old' ? root : process.cwd(), 'apps/worker/package.json')
	);
	const scenarios = read(arm + '/cedar.json');
	for (let rep = 1; rep <= run.repetitions; rep++) {
		for (const s of scenarios) {
			const db = structuredClone(s.tables);
			const fixture = world(db, load);
			const updates = new Set();
			for (let idx = 0; idx < s.turns.length; idx++) {
				const row = run.turns.find(
					(r) => r.arm === arm && r.rep === rep && r.id === s.id && r.idx === idx
				);
				assert(row && row.message === s.turns[idx].message);
				for (const [i, result] of row.results.entries()) {
					if (!result.success || result.tool_name !== 'update_onto_task') continue;
					const args = JSON.parse(row.calls[i].function.arguments);
					assert.equal(args.task_id, result.result.task_id);
					fixture.execute(result.tool_name, args, row);
					updates.add(args.task_id);
				}
				for (const id of updates) {
					const saved = row.tables.onto_tasks.find((t) => t.id === id);
					const next = db.onto_tasks.find((t) => t.id === id);
					const diff = [...new Set([...Object.keys(saved), ...Object.keys(next)])].filter(
						(k) => !isDeepStrictEqual(saved[k], next[k])
					);
					for (const key of diff) {
						assert(
							['description', 'props', 'calendar_sync'].includes(key),
							'Unexpected field changed in projection ' + key
						);
						if (key === 'props') {
							const strip = ({ description, ...rest }) => rest;
							assert.deepEqual(strip(saved.props), strip(next.props));
						}
					}
					if (diff.length) log.push({ arm, rep, scenario: s.id, idx, id, diff });
					row.tables.onto_tasks[row.tables.onto_tasks.indexOf(saved)] =
						structuredClone(next);
				}
			}
		}
	}
}
const out = join(dir, dest);
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(join(out, 'results.json'), JSON.stringify({ ...run, projectionLog: log }), {
	mode: 0o600
});
console.log('Offline task projections', log.length);
