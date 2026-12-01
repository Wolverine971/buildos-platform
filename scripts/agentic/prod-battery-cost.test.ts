// scripts/agentic/prod-battery-cost.test.ts
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { test } from 'node:test';
import {
	batteryRunCost,
	productionCharges,
	readBatteryCostCaptures,
	type ProductionCharge
} from './prod-battery-cost';

const turn = (repetition: number, turnIndex: number, ok = true) => ({
	scenarioId: 'two-turn-case',
	repetition,
	turnIndex,
	streamRunId: `s${repetition}-${turnIndex}`,
	resultClass: ok ? 'end_to_end_pass' : 'behavior_failure'
});
const scorecard = {
	cases: [{ scenarioId: 'two-turn-case', expectedTurnCount: 2 }],
	turns: [turn(1, 1), turn(1, 2), turn(2, 1), turn(2, 2, false)]
};
const charge = (id: string, stream: string | null, usd: number | null): ProductionCharge => ({
	id,
	stream_run_id: stream,
	chat_session_id: 'this-session',
	openrouter_usage_cost_usd: usd,
	total_cost_usd: 0.99,
	cost_source: null,
	billing_disposition: null
});
const rows = [
	...scorecard.turns.map((t) => charge(t.streamRunId, t.streamRunId, 0.01)),
	charge('finder', null, 0.005)
];
const receipt = (providerRequestId: string, totalCost: number) => ({
	providerRequestId,
	totalCost,
	billingDisposition: 'settled',
	costSource: 'provider_reported'
});
const noJudge = { result: { sessionId: 'this-session' }, judgeInput: null, judgeAttempts: [] };

test('one verified two-turn trial bears all production and grader spend across both trials', () => {
	const first = receipt('g1', 0.004);
	const cost = batteryRunCost(
		scorecard,
		2,
		productionCharges([...rows, rows[0]!], scorecard, [noJudge]),
		[
			noJudge,
			noJudge,
			noJudge,
			{
				judgeAttempts: [
					{ usage: [first] }, // the billed first attempt was retried
					{ usage: [first, receipt('g2', 0.003)] } // duplicate receipt is not a second charge
				]
			}
		]
	);
	assert.equal(cost.verifiedCaseTrials, 1);
	assert.equal(cost.scheduledCaseTrials, 2);
	assert.equal(cost.productionModelCalls, 5);
	assert.equal(cost.productionModelUsd, 0.045);
	assert.equal(cost.judgeSettledCalls, 2);
	assert.equal(cost.judgeUsd, 0.007);
	assert.equal(cost.costPerVerifiedCaseUsd, 0.052);
	assert.equal(cost.status, 'complete');
});

test('includes session-only finder charges, excludes unrelated sessions, and marks unlinked rows ambiguous', () => {
	const foreign = { ...charge('foreign', 'other-stream', 2), chat_session_id: 'other-session' };
	const scoped = productionCharges([...rows, foreign], scorecard, [noJudge]);
	assert.equal(scoped.productionModelUsd, 0.045);
	assert.equal(scoped.unrelatedProductionCallsExcluded, 1);
	const unknown = { ...charge('unknown', null, 0.1), chat_session_id: null };
	const incomplete = productionCharges([...rows, unknown], scorecard, [noJudge]);
	assert.equal(incomplete.productionModelUsd, null);
	assert.equal(incomplete.unscopedProductionCalls, 1);
});

test('reconciles task extraction against saved fixtures and mutation receipts after cleanup', (t) => {
	const directory = mkdtempSync(join(tmpdir(), 'battery-extraction-'));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	const card = {
		cases: [{ scenarioId: 'calendar', expectedTurnCount: 1 }],
		turns: [{ ...turn(1, 1), scenarioId: 'calendar' }]
	};
	const capture = {
		result: {
			streamRunId: 's1-1',
			sessionId: 'this-session',
			toolResults: [
				{
					success: true,
					affected_entities: [{ kind: 'task', operation: 'created', id: 'created-task' }]
				},
				{
					success: false,
					affected_entities: [{ kind: 'task', operation: 'created', id: 'failed-task' }]
				}
			]
		},
		seed: { projectId: 'fixture' },
		before: {
			onto_tasks: [
				{ id: 'seed-task', project_id: 'fixture' },
				{ id: 'other-task', project_id: 'other-project' }
			]
		},
		judgeAttempts: []
	};
	const file = join(directory, 'calendar-1-1.json');
	writeFileSync(file, JSON.stringify(capture));
	const captures = readBatteryCostCaptures(directory, card);
	const background = (id: string, taskId: string | null, usd: number) => ({
		...charge(id, null, usd),
		chat_session_id: null,
		operation_type: 'task_entity_extraction',
		extraction_task_id: taskId
	});
	const seed = background('seed', 'seed-task', 0.00002898);
	const created = background('created', 'created-task', 0.00017996);
	const charges = [charge('chat', 's1-1', 0.01), seed, created, seed];
	const production = productionCharges(charges, card, captures);
	assert.equal(production.taskExtractionCalls, 2);
	assert.equal(production.taskExtractionReportedUsd, 0.00020894);
	assert.equal(production.productionModelCalls, 3);
	assert.equal(batteryRunCost(card, 1, production, captures).costPerVerifiedCaseUsd, 0.01020894);
	for (const other of [
		background('other', 'other-task', 0.1),
		background('failed', 'failed-task', 0.1),
		background('legacy', null, 0.1),
		{ ...background('unknown', 'seed-task', 0.1), operation_type: 'unknown' }
	]) {
		const incomplete = productionCharges([...charges, other], card, captures);
		assert.equal(incomplete.unscopedProductionCalls, 1);
		assert.equal(incomplete.productionModelUsd, null);
	}
	assert.equal(
		productionCharges([{ ...seed, stream_run_id: 'foreign' }], card, captures)
			.unrelatedProductionCallsExcluded,
		1
	);
	writeFileSync(
		file,
		JSON.stringify({ ...capture, result: { ...capture.result, streamRunId: 'stale' } })
	);
	assert.equal(
		productionCharges(charges, card, readBatteryCostCaptures(directory, card))
			.unscopedProductionCalls,
		2
	);
});

test('failed, missing or duplicated turn positions never verify a trial; zero successes have no unit price', () => {
	const partial = { ...scorecard, turns: [turn(1, 1), turn(2, 2), turn(2, 2)] };
	const cost = batteryRunCost(partial, 2, productionCharges(rows, partial, [noJudge]), [
		noJudge,
		noJudge,
		noJudge
	]);
	assert.equal(cost.verifiedCaseTrials, 0);
	assert.equal(cost.totalUsd, 0.045);
	assert.equal(cost.costPerVerifiedCaseUsd, null);
});

test('no judge call and a confirmed released zero are measurable; partial evidence cannot become zero spend', () => {
	const prod = productionCharges(rows, scorecard, [noJudge]);
	const captures = [noJudge, noJudge, noJudge];
	const zero = batteryRunCost(scorecard, 2, prod, [
		...captures,
		{
			judgeAttempts: [{ usage: [{ totalCost: 0, billingDisposition: 'released' }] }]
		}
	]);
	assert.equal(zero.judgeUsd, 0);
	assert.equal(zero.status, 'complete');
	for (const correction of [
		null,
		{ judgeInput: {}, judgeAttempts: [] },
		{ judgeAttempts: [{ usage: [] }] },
		{ judgeAttempts: [{ usage: [{ ...receipt('g', 0.02), costSource: 'catalog_estimate' }] }] },
		{ judgeAttempts: [{ usage: [{ ...receipt('g', 0), billingDisposition: 'uncertain' }] }] },
		{ judgeAttempts: [{ usage: [receipt('g', 0.01), receipt('g', 0.02)] }] }
	]) {
		const cost = batteryRunCost(scorecard, 2, prod, [...captures, correction]);
		assert.equal(cost.status, 'incomplete');
		assert.equal(cost.judgeUsd, null);
		assert.equal(cost.totalUsd, null);
		assert.equal(cost.costPerVerifiedCaseUsd, null);
	}
	const missing = productionCharges(rows.slice(1), scorecard, [noJudge]);
	assert.equal(missing.productionModelUsd, null);
	assert.equal(missing.missingProductionStreams, 1);
	assert.equal(productionCharges(null, scorecard, [noJudge]).productionLedgerAvailable, false);
	const estimate = productionCharges([...rows, charge('estimate', null, null)], scorecard, [
		noJudge
	]);
	assert.equal(estimate.productionReportedUsd, 0.045);
	assert.equal(estimate.unpricedProductionCalls, 1);
	assert.equal(estimate.productionModelUsd, null);
});

test('the Markdown scorecard renders canonical costs and handles an old baseline and missing receipts', (t) => {
	const dir = mkdtempSync(join(tmpdir(), 'battery-cost-render-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const renderer = fileURLToPath(
		new URL('../../apps/web/scripts/agentic-e2e/render-scorecard.mjs', import.meta.url)
	);
	const bare = { kind: 'agentic_chat_battery_scorecard', cases: [], configuration: {} };
	const currentPath = join(dir, 'current.json');
	const baselinePath = join(dir, 'old.json');
	writeFileSync(baselinePath, JSON.stringify(bare));
	const prod = productionCharges(rows, scorecard, [noJudge]);
	for (const capture of [noJudge, null]) {
		const cost = batteryRunCost(scorecard, 2, prod, [noJudge, noJudge, noJudge, capture]);
		writeFileSync(currentPath, JSON.stringify({ ...bare, cost }));
		const report = execFileSync(process.execPath, [renderer, currentPath, baselinePath], {
			encoding: 'utf8'
		});
		assert.ok(report.includes('Cost per verified case trial'));
		assert.ok(
			report.includes(
				capture
					? '| Current | 1/2 | $0.045000 | $0.000000 | $0.045000 | $0.045000 | complete |'
					: '| Current | 1/2 | $0.045000 | unavailable | unavailable | unavailable | incomplete |'
			)
		);
		assert.ok(!report.includes('| Baseline |'));
	}
});

// Optional replay from the historical, ignored raw artifacts; the ledger aggregate was saved at four decimals.
const decemberDirectory = process.env.AGENTIC_BATTERY_COST_REPLAY_DIR;
test('replays the December 1 Cedar run from saved receipts', { skip: !decemberDirectory }, () => {
	const directory = decemberDirectory!;
	const run = JSON.parse(readFileSync(join(directory, 'prod-battery.json'), 'utf8'));
	const card = JSON.parse(readFileSync(join(directory, 'scorecard.json'), 'utf8'));
	assert.equal(run.startedAt, '2026-12-01T05:05:50.475Z');
	const historicalProduction = {
		productionModelUsd: run.cost.productionModelUsd,
		productionReportedUsd: run.cost.productionModelUsd,
		productionLedgerAvailable: true,
		unscopedProductionCalls: 0,
		unrelatedProductionCallsExcluded: 0,
		productionModelCalls: run.cost.productionModelCalls,
		taskExtractionCalls: 0,
		taskExtractionReportedUsd: 0,
		unpricedProductionCalls: 0,
		missingProductionStreams: 0
	};
	const replay = batteryRunCost(
		card,
		run.repetitions,
		historicalProduction,
		readBatteryCostCaptures(join(directory, 'turns'), card)
	);
	assert.equal(replay.status, 'complete');
	assert.equal(replay.productionModelCalls, 210);
	assert.equal(replay.scheduledCaseTrials, 39);
	assert.equal(replay.verifiedCaseTrials, 36);
	assert.equal(replay.judgeSettledCalls, 6);
	assert.equal(replay.judgeUsd, 0.00436025);
	assert.equal(replay.totalUsd, 0.27586025);
	assert.equal(replay.costPerVerifiedCaseUsd?.toFixed(5), '0.00766');
	assert.notEqual(replay.totalUsd, run.cost.totalUsd);
});
