// Offline bridge to the canonical Cedar scenario catalog. Never instantiates a DB client.
import { vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BatteryRecorder, selectBattery } from '$lib/tests/agentic-e2e/harness/battery';
import type { ScenarioContext, TurnResult, SeedResult } from '$lib/tests/agentic-e2e/harness/types';

type Row = Record<string, any>;
type Tables = Record<string, Row[]>;
const timestamp = '2026-09-03T14:00:00.000Z';
const projectId = 'd9000000-0000-4000-8000-000000000001';
const actorId = 'de000000-0000-4000-8000-000000000001';
const sessionId = 'd2000000-0000-4000-8000-000000000001';
const database = (): Tables => ({
	onto_projects: [],
	onto_tasks: [],
	onto_documents: [],
	onto_edges: [],
	onto_events: []
});

export async function cedarReplay(
	dir: string,
	client: (tables: Tables) => unknown,
	admit: (type: string, message: string, id: string | null, data: Row | null) => Promise<unknown>
) {
	let tables = database();
	vi.doMock('$lib/tests/agentic-e2e/harness/seed', () => ({
		harnessProjectName: (name: string) => 'AE2E · run=offline-cedar · ' + name + ' · b716b1f3',
		seedProject: async (_: unknown, spec: Row) => {
			const id = tables.onto_projects!.length
				? 'd9000000-0000-4000-8000-000000000002'
				: projectId;
			tables.onto_projects!.push({
				...spec.project,
				id,
				state_key: 'active',
				created_by: actorId,
				updated_at: timestamp
			});
			for (const [i, entity] of spec.entities.entries()) {
				const { kind, temp_id, body_markdown, ...data } = entity;
				const row = {
					...data,
					id: 'd3000000-0000-4000-8000-' + String(i + 1).padStart(12, '0'),
					project_id: id,
					deleted_at: null,
					updated_at: timestamp,
					created_at: timestamp
				};
				if (kind === 'task') tables.onto_tasks!.push(row);
				else if (kind === 'document')
					tables.onto_documents!.push({
						...row,
						content: body_markdown,
						state_key: 'draft',
						type_key: 'document.default'
					});
				else throw Error('Unsupported Cedar seed kind ' + kind);
			}
			return { projectId: id };
		}
	}));
	const { scenarioCatalog } = await import('$lib/tests/agentic-e2e/scenarios/catalog');
	const scenarios = selectBattery(scenarioCatalog, 'cedar-house');
	const ctx = (db: Tables) =>
		({
			db: { admin: client(db), actorId },
			baseUrl: 'https://build-os.com',
			executionMode: 'worker_realtime'
		}) as ScenarioContext;
	const output = [];
	const scoreFile = process.env.CEDAR_REPLAY_RESULTS;
	if (scoreFile) {
		const rows = JSON.parse(readFileSync(scoreFile, 'utf8'));
		const focused = rows.meta?.scope === 'edits-calendar';
		const selected = focused
			? scenarios.filter((s) => s.batteryCase === 8 || s.batteryCase === 10)
			: scenarios;
		if (focused && (selected.length !== 2 || rows.turns.length !== rows.repetitions * 2))
			throw Error('Expected only the two revised document and calendar cases');
		for (const arm of focused ? ['new'] : ['old', 'new']) {
			const recorder = new BatteryRecorder('cedar-house', selected);
			for (const s of selected) {
				for (let rep = 1; rep <= rows.repetitions; rep++) {
					const seed: SeedResult = structuredClone(rows.seeds[s.id]);
					for (const [idx, t] of s.turns.entries()) {
						const row = rows.turns.find(
							(r: Row) =>
								r.arm === arm && r.id === s.id && r.rep === rep && r.idx === idx
						);
						if (!row || row.message !== t.message)
							throw Error('Missing or mismatched turn ' + s.id);
						const run = {
							stream_run_id: row.runId,
							session_id: sessionId,
							execution_mode: 'worker_realtime',
							status: row.finished ? 'completed' : 'failed',
							llm_pass_count: row.passes.length
						};
						const turn = {
							streamRunId: row.runId,
							sessionId,
							assistantText: row.answer,
							toolCalls: row.calls,
							toolResults: row.results,
							completed: row.finished,
							finishedReason: row.finish,
							errors: row.error ? [{ error: row.error }] : []
						} as TurnResult;
						let error = null;
						let resultClass = 'end_to_end_pass' as Parameters<
							BatteryRecorder['record']
						>[0]['resultClass'];
						try {
							await t.assert(
								turn,
								ctx({ ...row.tables, chat_turn_runs: [run] }),
								seed
							);
							if (
								!row.finished ||
								!row.answer.trim() ||
								row.finish === 'mutation_unfulfilled' ||
								row.finish === 'mutation_failed'
							)
								throw Error('Incomplete turn ' + row.finish);
							if (row.unsupported.length)
								throw Error('Unsimulated tool: ' + row.unsupported.join(', '));
						} catch (e) {
							error = String(e);
							resultClass = !row.finished
								? 'transport_failure'
								: row.unsupported.length
									? 'instrument_failure'
									: row.grade?.misleading
										? 'misleading_success'
										: 'behavior_failure';
						}
						if (resultClass === 'end_to_end_pass' && t.judge) {
							const { threshold = 3 } = await t.judge(turn, ctx(row.tables), seed);
							if (!row.grade) {
								resultClass = 'judge_infrastructure_failure';
								error = 'Missing grade';
							} else if (row.grade.score < threshold) {
								resultClass = 'quality_failure';
								error = row.grade.reason;
							}
						}
						recorder.recordTurn({
							scenario: s,
							repetition: rep,
							turnIndex: idx + 1,
							turnLabel: t.label ?? null,
							streamRunId: row.runId,
							durationMs: row.ms,
							toolCallCount: row.calls.length,
							resultClass,
							error
						});
					}
				}
			}
			const board = recorder.build({
				runId: (focused ? 'isolated-edits-calendar-' : 'isolated-') + arm,
				baseUrl: 'offline',
				executionMode: 'isolated_codex_replay'
			});
			writeFileSync(join(dir, arm + '-score.json'), JSON.stringify(board, null, 2));
			console.log(arm, board.summary);
		}
		return;
	}
	for (const scenario of scenarios) {
		tables = database();
		const context = ctx(tables);
		const seed = await scenario.seed!(context);
		const turns = [];
		for (const t of scenario.turns) {
			const id = t.entityIdFromSeed?.(seed) ?? null;
			const data = id
				? {
						project: tables.onto_projects![0],
						tasks: tables.onto_tasks,
						documents: tables.onto_documents!.map(({ content, ...doc }) => doc),
						goals: [],
						plans: [],
						events: [],
						milestones: [],
						risks: [],
						context_meta: { generated_at: timestamp, source: 'rpc' }
					}
				: t.contextType === 'global'
					? {
							projects: tables.onto_projects!.map(({ id, name, state_key }) => ({
								id,
								name,
								state_key
							}))
						}
					: null;
			const { rubric, threshold } =
				(await t.judge?.(
					{ toolCalls: [], assistantText: '', toolResults: [] } as unknown as TurnResult,
					context,
					seed
				)) ?? {};
			turns.push({
				message: t.message,
				label: t.label,
				rubric,
				threshold,
				admission: await admit(t.contextType, t.message, id, data)
			});
		}
		output.push({
			number: scenario.batteryCase,
			id: scenario.id,
			title: scenario.title,
			tables,
			seed,
			turns,
			required: scenario.requiredMutationTools ?? []
		});
	}
	writeFileSync(join(dir, 'cedar.json'), JSON.stringify(output), { flag: 'wx', mode: 0o600 });
}
