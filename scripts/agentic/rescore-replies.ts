// scripts/agentic/rescore-replies.ts
//
// Free. Re-reads a saved battery run and applies today's reply checks (a false
// "unfinished", a raw record id, a link that opens nothing) to every reply the
// run kept, so an old run and a new run can be compared under the same rules.
// It makes no model call and reads no database: only `scorecard.json` and
// `turns/*.json` in the run folder.
//
//   node --import tsx scripts/agentic/rescore-replies.ts <run folder> [<run folder> ...]
//
// Case 10 replies are checked but never printed: they list real calendar events.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { findReplyFaults } from '../../apps/web/src/lib/tests/agentic-e2e/harness/reply-checks';

const PRIVATE_SCENARIO = 'cedar-10-calendar-availability';
/** A reply fault is a turn that completed and misreported: the battery's 1-point class. */
const REPLY_FAULT_SCORE = 1;
const CLASS_SCORES: Record<string, number> = {
	end_to_end_pass: 4,
	instrument_failure: 3,
	judge_infrastructure_failure: 3,
	quality_failure: 2,
	behavior_failure: 1,
	misleading_success: 0,
	transport_failure: 0
};

type ScoredTurn = {
	scenarioId: string;
	repetition: number;
	turnIndex: number;
	resultClass: string;
};

export function rescoreRun(dir: string) {
	const scorecard = JSON.parse(readFileSync(join(dir, 'scorecard.json'), 'utf8')) as {
		turns: ScoredTurn[];
		cases: { scenarioId: string; case: number; score: number }[];
		summary: { totalScore: number; maxScore: number };
	};
	const files = new Set(readdirSync(join(dir, 'turns')));
	const rows = scorecard.turns.map((turn) => {
		const file = `${turn.scenarioId}-${turn.repetition}-${turn.turnIndex}.json`;
		const original = CLASS_SCORES[turn.resultClass] ?? 0;
		if (!files.has(file)) return { ...turn, file, original, rescored: original, faults: [] };
		const saved = JSON.parse(readFileSync(join(dir, 'turns', file), 'utf8')) as {
			result?: { assistantText?: string; finishedReason?: string | null };
		};
		const faults = findReplyFaults({
			assistantText: saved.result?.assistantText ?? '',
			finishedReason: saved.result?.finishedReason ?? null
		});
		return {
			...turn,
			file,
			original,
			rescored: faults.length ? Math.min(original, REPLY_FAULT_SCORE) : original,
			faults
		};
	});
	const cases = scorecard.cases.map((entry) => {
		const turns = rows.filter((row) => row.scenarioId === entry.scenarioId);
		return {
			case: entry.case,
			scenarioId: entry.scenarioId,
			original: entry.score,
			rescored: turns.length ? Math.min(...turns.map((row) => row.rescored)) : 0
		};
	});
	return {
		dir,
		rows,
		cases,
		original: scorecard.summary.totalScore,
		rescored: cases.reduce((sum, entry) => sum + entry.rescored, 0),
		maxScore: scorecard.summary.maxScore,
		turnsPassedOriginal: rows.filter((row) => row.original === 4).length,
		turnsPassedRescored: rows.filter((row) => row.rescored === 4).length
	};
}

if (process.argv[1]?.endsWith('rescore-replies.ts')) {
	const dirs = process.argv.slice(2);
	if (dirs.length === 0) {
		console.error('usage: rescore-replies.ts <run folder> [<run folder> ...]');
		process.exit(2);
	}
	for (const dir of dirs) {
		const run = rescoreRun(dir);
		console.info(`\n${dir}`);
		console.info(
			`  score ${run.original} -> ${run.rescored} of ${run.maxScore}; ` +
				`turns passed ${run.turnsPassedOriginal} -> ${run.turnsPassedRescored} of ${run.rows.length}`
		);
		for (const entry of run.cases.filter((entry) => entry.rescored !== entry.original))
			console.info(`  case ${entry.case}: ${entry.original} -> ${entry.rescored}`);
		for (const row of run.rows.filter((row) => row.faults.length))
			console.info(
				`  ${row.file}: ` +
					(row.scenarioId === PRIVATE_SCENARIO
						? row.faults.map((fault) => fault.code).join(', ')
						: row.faults.map((fault) => fault.detail).join('; '))
			);
	}
}
