// apps/web/src/lib/tests/agentic-e2e/harness/run-notes.ts
//
// A passing live run is silent (the test setup mutes the console) and its chat is deleted
// when the scenario ends. Set AGENTIC_E2E_NOTES_FILE to keep one JSON line per note, so a
// run can be read afterwards: what the person saw, what the judge said.
import { appendFileSync } from 'node:fs';

export function writeRunNote(label: string, value: Record<string, unknown>): void {
	const file = process.env.AGENTIC_E2E_NOTES_FILE?.trim();
	if (!file) return;
	appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), label, ...value }) + '\n');
}
