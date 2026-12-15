// Offline only. Check local receipts against turn evidence and compare the two scorecards.
const fs = require('node:fs');
const { join, resolve } = require('node:path');
const assert = require('node:assert/strict');
const loadWorker = require('node:module').createRequire(
	resolve(__dirname, '../../../apps/worker/package.json')
);
const { Lexer, marked } = loadWorker('marked');
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

function links(row) {
	const records = new Set();
	for (const p of row.tables.onto_projects) records.add('/projects/' + p.id);
	for (const kind of ['tasks', 'documents']) {
		for (const t of row.tables['onto_' + kind])
			records.add('/projects/' + t.project_id + '/' + kind + '/' + t.id);
	}
	// Markdown permits spaces around the destination and link titles. Ignore code
	// samples and images. The record oracle below is independent of the worker.
	const hrefs = [];
	marked.walkTokens(Lexer.lex(row.answer), (token) => {
		if (token.type !== 'link') return;
		const match =
			/^(?:https:\/\/(?:www\.)?build-os\.com)?(\/projects\/[^?#]+)(?:[?#].*)?$/i.exec(
				token.href
			);
		if (match) hrefs.push(match[1].replace(/\/$/, '').toLowerCase());
	});
	return { hrefs, missing: hrefs.filter((h) => !records.has(h)) };
}
function compare(dir, variant = 'live') {
	const run = read(join(dir, variant, 'results.json'));
	const receipts = join(dir, 'live', 'receipts');
	const arms = ['old', 'new'];
	const ledger = new Set();
	const boards = {};
	const perArm = {};
	const counts = { wins: 0, ties: 0, losses: 0 };
	const {
		scoreScenario
	} = require('../../../apps/web/src/lib/tests/agentic-e2e/harness/battery.ts');
	assert.equal(run.turns.length, 90);
	for (const arm of arms) {
		const board = read(join(dir, variant, arm + '-score.json'));
		boards[arm] = board;
		const total = (perArm[arm] = {
			score: board.summary.totalScore,
			fullPasses: 0,
			brokenLinks: 0,
			links: 0,
			calls: 0,
			input: 0,
			output: 0
		});
		const rows = run.turns.filter((r) => r.arm === arm);
		assert.equal(rows.length, 45);
		for (const row of rows) {
			assert.equal(board.turns.filter((t) => t.streamRunId === row.runId).length, 1);
			const audit = links(row);
			total.brokenLinks += audit.missing.length;
			total.links += audit.hrefs.length;
			for (const pass of [...row.passes, ...(row.judge ? [row.judge] : [])]) {
				assert(!ledger.has(pass.num));
				ledger.add(pass.num);
				const receipt = read(
					join(receipts, String(pass.num).padStart(3, '0') + '.receipt')
				);
				for (const key of ['arm', 'rep', 'number', 'idx'])
					assert.equal(receipt[key], row[key]);
				assert.equal(receipt.model, 'gpt-5.6-luna');
				assert.equal(receipt.lane, pass.lane);
				assert.equal(receipt.status, 0);
				assert.deepEqual(receipt.usage, pass.usage);
				total.calls++;
				total.input += receipt.usage.input_tokens;
				total.output += receipt.usage.output_tokens;
			}
		}
		assert.equal(total.calls, run.count[arm]);
	}
	assert.equal(
		ledger.size,
		fs.readdirSync(receipts).filter((f) => f.endsWith('.request')).length
	);
	assert(ledger.size <= 450);
	const cases = boards.old.cases.map((c) => {
		const pair = { case: c.case, original: [], revised: [] };
		for (let rep = 1; rep <= run.repetitions; rep++) {
			const [original, revised] = arms.map((arm) => {
				const resultClasses = boards[arm].turns
					.filter((t) => t.scenarioId === c.scenarioId && t.repetition === rep)
					.map((t) => t.resultClass);
				assert.equal(resultClasses.length, c.expectedTurnCount);
				const score = scoreScenario({ resultClasses });
				if (score === 4) perArm[arm].fullPasses++;
				return score;
			});
			pair.original.push(original);
			pair.revised.push(revised);
			counts[revised > original ? 'wins' : revised < original ? 'losses' : 'ties']++;
		}
		return pair;
	});
	console.table(cases);
	console.table(perArm);
	console.log('Revised vs original', counts);
}
if (require.main === module) compare(resolve(process.argv[2]), process.argv[3]);
module.exports = { links, compare };
