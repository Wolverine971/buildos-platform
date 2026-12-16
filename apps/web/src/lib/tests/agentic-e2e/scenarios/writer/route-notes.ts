// apps/web/src/lib/tests/agentic-e2e/scenarios/writer/route-notes.ts
//
// Route problems (a required read not called, a denied read called) for writer cases
// 14, 15 and 16, held until the case's last turn.
//
// A failed assert stops a case. On today's product `read_saved_text` does not exist, so a
// route check that threw on the first recall would stop the case there, and the later
// recalls, where today's product really loses the paste, would never run. So each turn
// records its route problems in `seed.notes` (every turn gets the same seed object) and
// the last turn reports them all. A wrong recall table still fails its own turn at once.
import { READ_SAVED_TEXT_TOOL_NAME } from '@buildos/shared-types';
import { savedTextShownWholeOpening } from '$lib/services/agentic-chat-v2/saved-texts/saved-text-cards';
import type { ScenarioContext, SeedResult, TurnResult } from '../../harness/types';

export interface RouteNote {
	turn: number;
	label: string;
	problems: string[];
}

const KEY = 'savedTextRouteNotes';

function notes(seed: SeedResult): RouteNote[] {
	const existing = seed.notes[KEY];
	return Array.isArray(existing) ? (existing as RouteNote[]) : [];
}

/** Keep one turn's route problems (an empty list too, so a rerun of the turn replaces them). */
export function recordRouteProblems(
	seed: SeedResult,
	turn: number,
	label: string,
	problems: readonly string[]
): void {
	seed.notes[KEY] = [
		...notes(seed).filter((entry) => entry.turn !== turn),
		{ turn, label, problems: [...problems] }
	].sort((a, b) => a.turn - b.turn);
}

/** Every route problem recorded so far, one line each, by turn. */
export function collectedRouteProblems(seed: SeedResult): string[] {
	return notes(seed).flatMap((entry) =>
		entry.problems.map((problem) => `turn ${entry.turn} (${entry.label}) route: ${problem}`)
	);
}

/**
 * Whether one saved text reached the model on this turn: read back with `read_saved_text`, or
 * shown whole in the turn's own history (the no-wait step: a small saved text out of view
 * rides the memory note whole). The second is read from the turn's frozen input
 * (`chat_turn_input_artifacts.history`), looking for the opening line BuildOS itself writes.
 */
export async function savedTextReachedModelProblem(
	ctx: ScenarioContext,
	turn: TurnResult,
	ordinal: number,
	what: string
): Promise<string | null> {
	const called = turn.toolCalls.map((call) => call.function.name);
	if (called.includes(READ_SAVED_TEXT_TOOL_NAME)) return null;
	const shown = await savedTextShownWholeInTurn(ctx, turn, ordinal);
	if (shown === true) return null;
	const calledList = `[${called.join(', ') || 'none'}]`;
	return shown === false
		? `${what} was neither read back with ${READ_SAVED_TEXT_TOOL_NAME} nor shown whole in the turn's history; called ${calledList}`
		: `${what}: did not call ${READ_SAVED_TEXT_TOOL_NAME} and the turn's history could not be read (${shown}); called ${calledList}`;
}

/** true or false from the frozen history, or a short reason it could not be read. */
async function savedTextShownWholeInTurn(
	ctx: ScenarioContext,
	turn: TurnResult,
	ordinal: number
): Promise<boolean | string> {
	if (!turn.streamRunId) return 'no stream run id';
	const { data: run, error: runError } = await ctx.db.admin
		.from('chat_turn_runs')
		.select('id')
		.eq('stream_run_id', turn.streamRunId)
		.maybeSingle();
	if (runError) return runError.message;
	if (!run) return 'no turn run';
	const { data: artifacts, error } = await ctx.db.admin
		.from('chat_turn_input_artifacts')
		.select('history')
		.eq('turn_run_id', run.id);
	if (error) return error.message;
	if (!artifacts || artifacts.length === 0) return 'no frozen input';
	const opening = savedTextShownWholeOpening(ordinal);
	return artifacts.some((artifact) => JSON.stringify(artifact.history).includes(opening));
}
