// apps/web/src/lib/tests/agentic-e2e/harness/turn-sequencing.ts
import type { WriteClaimVerdict } from './judge';
import type { AgenticChatCompletionRequestDispositionV1 } from '@buildos/agentic-chat-runtime/loop';

/** A scenario read the saved records and found a requested effect missing or incorrect. */
export class PersistedEffectMismatch extends Error {
	override name = 'PersistedEffectMismatch';
}

export interface CheckedTurnJudgeResult {
	score: number;
	passed: boolean;
	reasoning: string;
	threshold: number;
}

export type CheckedTurnJudgeOutcome =
	| { status: 'not_configured' }
	| { status: 'not_reached' }
	| { status: 'passed' | 'failed'; result: CheckedTurnJudgeResult }
	| { status: 'error'; error: unknown };

export interface CheckedTurnOutcome {
	deterministicAssertionPassed: boolean;
	deterministicAssertionError: unknown | null;
	writeReadback?: {
		disposition: AgenticChatCompletionRequestDispositionV1 | null;
		receiptError?: string;
		answerClaim?: WriteClaimVerdict;
		judgeError?: string;
	};
	judge: CheckedTurnJudgeOutcome;
	overallError: unknown | null;
}

interface CheckedTurnOptions {
	hasFollowup: boolean;
	assertTurn: () => Promise<void>;
	judgeTurn?: () => Promise<CheckedTurnJudgeResult>;
	readCompletionDisposition?: () => Promise<AgenticChatCompletionRequestDispositionV1 | null>;
	judgeFailedWriteClaim?: (failedCheck: string) => Promise<WriteClaimVerdict>;
	/** Capture evidence before the harness mutates a running turn for follow-up release. */
	captureTurn?: (outcome: CheckedTurnOutcome) => Promise<void>;
	releaseForFollowup: () => Promise<void>;
	/**
	 * Let the case go on to its next turn when the only thing wrong with this one is
	 * the judge's verdict (or the judge itself failing). The turn is still captured
	 * and scored as failed, and the error is handed back for the runner to raise once
	 * the case is over. A failed deterministic check always stops the case: later
	 * turns would run on records that are not what they expect. Off unless a
	 * scenario asks for it, so batteries that stop at the first failure are unchanged.
	 */
	deferJudgeFailure?: boolean;
}

export interface CheckedTurnResult {
	/** The judge failure of a turn that was allowed to continue, or null. */
	deferredJudgeError: unknown | null;
}

/** Keep any harness mutation strictly after all checks of the observed turn. */
export async function checkTurnBeforeFollowupRelease({
	hasFollowup,
	assertTurn,
	judgeTurn,
	readCompletionDisposition,
	judgeFailedWriteClaim,
	captureTurn,
	releaseForFollowup,
	deferJudgeFailure
}: CheckedTurnOptions): Promise<CheckedTurnResult> {
	let checkError: unknown | null = null;
	let judgeOnlyFailure = false;
	let deterministicAssertionPassed = false;
	let deterministicAssertionError: unknown | null = null;
	let judgeOutcome: CheckedTurnJudgeOutcome = judgeTurn
		? { status: 'not_reached' }
		: { status: 'not_configured' };
	try {
		try {
			await assertTurn();
			deterministicAssertionPassed = true;
		} catch (error) {
			deterministicAssertionError = error;
			throw error;
		}
		if (judgeTurn) {
			try {
				const result = await judgeTurn();
				judgeOutcome = { status: result.passed ? 'passed' : 'failed', result };
				if (!result.passed) {
					throw new Error(
						`LLM judge scored ${result.score}/5 (needed ${result.threshold}): ${result.reasoning}`
					);
				}
			} catch (error) {
				if (judgeOutcome.status === 'not_reached') {
					judgeOutcome = { status: 'error', error };
				}
				judgeOnlyFailure = true;
				throw error;
			}
		}
	} catch (error) {
		checkError = error;
		if (!(deferJudgeFailure && hasFollowup && judgeOnlyFailure)) throw error;
	} finally {
		if (captureTurn) {
			let writeReadback: CheckedTurnOutcome['writeReadback'];
			if (deterministicAssertionError instanceof PersistedEffectMismatch) {
				try {
					writeReadback = { disposition: (await readCompletionDisposition?.()) ?? null };
				} catch (error) {
					writeReadback = { disposition: null, receiptError: String(error) };
				}
				if (writeReadback.disposition !== 'request_fulfilled' && judgeFailedWriteClaim) {
					try {
						writeReadback.answerClaim = await judgeFailedWriteClaim(
							deterministicAssertionError.message
						);
					} catch (error) {
						writeReadback.judgeError = String(error);
					}
				}
			}
			await captureTurn({
				deterministicAssertionPassed,
				deterministicAssertionError,
				...(writeReadback ? { writeReadback } : {}),
				judge: judgeOutcome,
				overallError: checkError
			});
		}
	}
	if (hasFollowup) await releaseForFollowup();
	return { deferredJudgeError: checkError };
}
