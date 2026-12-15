// apps/web/src/lib/tests/agentic-e2e/scenarios/writer/judge-input-replay.test.ts
//
// A free replay of what the judge is sent. A paid battery run saves every turn
// under output/agentic-prod-battery/<run>/turns/. Point WRITER_REPLAY_RUN_DIR at
// one run and this rebuilds, from the saved reply, the saved documents and the
// saved tool results, the exact prompt today's rubrics would send the judge for
// each judged writer turn. It sends nothing and calls no model, so a rubric
// change can be read against real replies before anyone pays for a rerun.
// Without the variable every test here is skipped.
//
//   WRITER_REPLAY_RUN_DIR=output/agentic-prod-battery/<run> \
//   WRITER_REPLAY_OUT_DIR=<folder for the prompts> \
//   pnpm --filter @buildos/web exec vitest run \
//     src/lib/tests/agentic-e2e/scenarios/writer/judge-input-replay.test.ts
//
// What it cannot show is the verdict: only a paid run has the judge read the prompt.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CITED_CHECKLIST_SYSTEM_PROMPT } from '../../harness/cited-checklist';
import { buildJudgeRequestOptions } from '../../harness/judge-request';
import type { JudgeSpec, ScenarioContext, SeedResult, TurnResult } from '../../harness/types';
import { scenarioCatalog } from '../catalog';
import {
	COUNT_REWRITE,
	SECTION_COLD_OPEN,
	SECTION_SOURCES,
	SECTION_TIDE_LOG,
	TIDE_LOG_REWRITE,
	scriptSectionBody
} from './fixture';
import {
	replaceReceiptJudgeSpec,
	rewriteJudgeSpec,
	saveExplainJudgeSpec,
	type SectionEditEvidence
} from './rubrics';
import {
	comparePlaces,
	documentChangeReceipts,
	placeInDocumentTree,
	type DocumentTreeNodeLike
} from './sections';

const REPO_ROOT = fileURLToPath(new URL('../../../../../../../../', import.meta.url));
const fromRepo = (path: string) => (isAbsolute(path) ? path : resolve(REPO_ROOT, path));
const RUN_DIR = process.env.WRITER_REPLAY_RUN_DIR
	? fromRepo(process.env.WRITER_REPLAY_RUN_DIR)
	: '';
const OUT_DIR = process.env.WRITER_REPLAY_OUT_DIR
	? fromRepo(process.env.WRITER_REPLAY_OUT_DIR)
	: '';

interface SavedRow {
	id: string;
	content?: string | null;
	type_key?: string;
	state_key?: string;
	doc_structure?: { root?: DocumentTreeNodeLike[] } | null;
}
interface SavedSnapshot {
	projects?: SavedRow[];
	onto_documents?: SavedRow[];
}
interface SavedTurn {
	message: string;
	seed: SeedResult & { projectId?: string };
	before: SavedSnapshot;
	after: SavedSnapshot;
	result: TurnResult;
	judgeInput?: { rubric?: string; transcript?: string } | null;
	checkOutcome?: { judge?: { status?: string; result?: { reasoning?: string } } };
}

const savedScript = (turn: SavedTurn, side: 'before' | 'after') =>
	(turn[side].onto_documents ?? []).find((row) => row.id === turn.seed.entityIds.script);
const savedPlace = (turn: SavedTurn, side: 'before' | 'after') => {
	const project = (turn[side].projects ?? []).find((row) => row.id === turn.seed.projectId);
	const script = turn.seed.entityIds.script;
	return project?.doc_structure?.root && script
		? placeInDocumentTree(project.doc_structure.root, script)
		: null;
};

function sectionEditEvidence(turn: SavedTurn, heading: string): SectionEditEvidence {
	const before = savedScript(turn, 'before');
	const after = savedScript(turn, 'after');
	if (!before || !after) throw new Error('the saved turn does not hold the script on both sides');
	return {
		heading,
		before: before.content ?? '',
		after: after.content ?? '',
		receipts: documentChangeReceipts(turn.result.toolResults).filter(
			(receipt) => receipt.document_id === null || receipt.document_id === after.id
		),
		place: comparePlaces(savedPlace(turn, 'before'), savedPlace(turn, 'after')),
		documentType: after.type_key,
		documentState: after.state_key
	};
}

/** Today's judge input for one saved turn, or null when the turn is not judged. */
async function judgeInputToday(
	scenarioId: string,
	turnNumber: number,
	turn: SavedTurn
): Promise<(JudgeSpec & { transcript: string }) | null> {
	const reply = turn.result.assistantText;
	if (scenarioId === 'writer-02-rewrite-keeps-facts') {
		const oracle = turnNumber === 1 ? COUNT_REWRITE : TIDE_LOG_REWRITE;
		return rewriteJudgeSpec({
			oracle,
			storyFeel: turnNumber === 2,
			sectionBefore: scriptSectionBody(oracle.heading),
			scriptAfter: savedScript(turn, 'after')?.content ?? '',
			reply
		});
	}
	if (scenarioId === 'writer-03-replace-one-section') {
		return replaceReceiptJudgeSpec({
			reply,
			evidence: sectionEditEvidence(turn, SECTION_COLD_OPEN)
		});
	}
	if (scenarioId === 'writer-04-save-then-explain') {
		return saveExplainJudgeSpec({
			reply,
			evidence: sectionEditEvidence(turn, SECTION_SOURCES),
			tideLogSection: scriptSectionBody(SECTION_TIDE_LOG)
		});
	}
	// The other judged turns build their input from the reply and the seed alone.
	const hook = scenarioCatalog.find((scenario) => scenario.id === scenarioId)?.turns[
		turnNumber - 1
	]?.judge;
	if (!hook) return null;
	return (await hook(turn.result, {} as ScenarioContext, turn.seed)) as JudgeSpec & {
		transcript: string;
	};
}

describe.skipIf(!RUN_DIR)('writer judge input, replayed from a saved run (no model call)', () => {
	const turnsDir = resolve(RUN_DIR, 'turns');
	const files = RUN_DIR && existsSync(turnsDir) ? readdirSync(turnsDir).sort() : [];
	const writerTurns = files.flatMap((file) => {
		const match = /^(writer-\d\d-[a-z0-9-]+)-(\d+)-(\d+)\.json$/.exec(file);
		return match
			? [{ file, scenarioId: match[1]!, attempt: Number(match[2]), turn: Number(match[3]) }]
			: [];
	});

	it('finds saved writer turns in the run', () => {
		expect(writerTurns.length).toBeGreaterThan(0);
	});

	it.each(writerTurns)('rebuilds the judge prompt for $file', async (entry) => {
		const saved = JSON.parse(readFileSync(resolve(turnsDir, entry.file), 'utf8')) as SavedTurn;
		const spec = await judgeInputToday(entry.scenarioId, entry.turn, saved);
		if (!spec) return; // a turn only code grades
		const request = buildJudgeRequestOptions({
			systemPrompt: CITED_CHECKLIST_SYSTEM_PROMPT,
			rubric: spec.rubric,
			transcript: spec.transcript,
			models: ['not-sent'],
			signal: new AbortController().signal,
			onUsage: () => undefined
		});
		const sent = JSON.parse(spec.transcript) as { candidate: string; record?: object };
		expect(sent.candidate.length).toBeGreaterThan(0);
		expect(request.userPrompt).toContain(spec.rubric);
		const summary = {
			turn: entry.file,
			judge_then: saved.checkOutcome?.judge?.status ?? 'unknown',
			said_then: saved.checkOutcome?.judge?.result?.reasoning?.slice(0, 400) ?? null,
			prompt_changed: saved.judgeInput
				? saved.judgeInput.rubric !== spec.rubric ||
					saved.judgeInput.transcript !== spec.transcript
				: null,
			record_keys_now: Object.keys(sent.record ?? {})
		};
		console.log(JSON.stringify(summary, null, 2));
		if (OUT_DIR) {
			mkdirSync(OUT_DIR, { recursive: true });
			writeFileSync(
				resolve(OUT_DIR, entry.file.replace(/\.json$/, '.judge-prompt.txt')),
				`SYSTEM:\n${request.systemPrompt}\n\nUSER:\n${request.userPrompt}\n`
			);
		}
	});
});
