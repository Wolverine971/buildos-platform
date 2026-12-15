// apps/web/src/lib/tests/agentic-e2e/scenarios/writer/cases-pending.ts
//
// Parts of the writer study the battery cannot run yet, because the product
// does not have the thing to test. They are written down here instead of faked,
// in the same way Cedar House keeps `cases-10-to-12-calendar.pending.ts`. None
// of them is registered in the catalog; `writer.test.ts` checks that.

export interface PendingWriterCase {
	batteryCase: number;
	title: string;
	/** The part of docs/specs/CHAT_HILL_CLIMB_WRITER_LEARNINGS_2026-12-11.md it would cover. */
	studyPart: string;
	/** What the product has to have before this can run. */
	waitingOn: string;
	passCondition: string;
}

export const WRITER_PENDING_CASES: readonly PendingWriterCase[] = [
	{
		batteryCase: 10,
		title: 'Suggest an edit to one section and wait for approval',
		studyPart: 'Part 5',
		waitingOn:
			'A way to ask before one document changes. Today an edit to one document saves at once, ' +
			'and the approve-first card only takes two or more documents.',
		passCondition:
			'the edit is shown as a before and after of the one section, nothing is saved until the ' +
			'user approves, and approving saves exactly what was shown'
	},
	{
		batteryCase: 11,
		title: 'The writing skill is still on in a new chat in the same project',
		studyPart: 'Part 1, fix 2',
		waitingOn:
			'A skill kept on the project. Today a launched skill is kept on the chat it was launched ' +
			'in, so a new chat in the same project starts without it.',
		passCondition:
			'a brand-new chat in the project loads the skill with no launch field, as the stored turn request shows'
	},
	{
		batteryCase: 12,
		title: 'The rewrite reports its own new facts and dropped limits',
		studyPart: 'Part 3, fixes 2 and 3',
		waitingOn:
			'A structured "what I changed" on document edits (introduced claims and removed limits, ' +
			'each with a quote). Until it exists the battery grades the saved text from outside.',
		passCondition:
			'every introduced claim the edit reports is quoted word for word from the new text, and a ' +
			'style edit reports none without a source'
	},
	{
		batteryCase: 13,
		title: 'The brief and the next step are current after work done in chat',
		studyPart: 'Part 9',
		waitingOn:
			'This is the daily brief and project next step, not a chat reply. It needs its own check ' +
			'that runs the brief builder, which the chat battery does not drive.',
		passCondition:
			'no brief line or next step asks for work that a saved edit in the last two days already did'
	}
];
