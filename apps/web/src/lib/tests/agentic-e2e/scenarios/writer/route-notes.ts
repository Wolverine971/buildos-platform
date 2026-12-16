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
import type { SeedResult } from '../../harness/types';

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
