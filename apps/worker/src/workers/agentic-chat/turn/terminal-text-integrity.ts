// apps/worker/src/workers/agentic-chat/turn/terminal-text-integrity.ts
import {
	type FastToolExecution,
	type FinalizationGuardResult,
	type TurnContract,
	type UnfulfilledMutationOutcomeDisclosureV1,
	applyFinalizationGuard,
	collectGatewayWriteIntentOps,
	enforceMutationOutcomeIntegrity,
	extractReviewedRequestExpectation,
	resolveRequestExpectationOutcome
} from '@buildos/agentic-chat-runtime/loop';
import { resolveReviewedTurnContractFromExecutions } from './reviewed-turn-contract';

export type AgenticChatTerminalTextIntegrityResultV1 = {
	assistantText: string;
	finishedReason: string;
	correctionDelta: string | null;
	finalizationGuard: FinalizationGuardResult | null;
};

const UNFULFILLED_TURN_NOTICE =
	'I could not finish the full request in this turn. The remaining work is still pending.';

/**
 * Apply the deterministic terminal floors after every provider/tool round is
 * durable and before the worker's terminal CAS.
 *
 * Every floor reads structure only: the write ledger, the reviewed contract or
 * request expectation, and the provider's finish reason. The model's answer is
 * never classified; receipts are appended under it, never substituted
 * (AGENTS.md "Never classify language with regex").
 */
export function enforceAgenticChatTerminalTextIntegrityV1(input: {
	assistantText: string;
	finishedReason: string;
	/**
	 * Unused since the project-create claim regex was retired (2026-09-23); a
	 * project-create turn declares a contract, whose unfulfilled outcomes are
	 * disclosed like any other. Kept so executor call sites stay unchanged.
	 */
	contextType: string;
	toolExecutions: FastToolExecution[];
	/**
	 * The provider's record-link pass. The text appended here is built by code and
	 * names a target by ID when no tool result carried its title; this turns such an
	 * ID into the same named link the reply itself gets.
	 */
	groundCorrection?: (text: string) => string;
}): AgenticChatTerminalTextIntegrityResultV1 {
	const turnContract =
		extractReviewedRequestExpectation(input.toolExecutions) ??
		resolveReviewedTurnContractFromExecutions(input.toolExecutions);
	const mutationRequested =
		turnContract !== null || collectGatewayWriteIntentOps(input.toolExecutions).length > 0;
	// Declared outcomes the ledger cannot prove complete are computed here, before
	// the text floors run, so partial fulfilment (2 of 6 moves) is disclosed to the
	// user and marks the turn instead of living only in message metadata.
	const unfulfilledOutcomes = collectUnfulfilledOutcomeDisclosures(
		turnContract,
		input.toolExecutions,
		input.finishedReason
	);
	const integrityText = enforceMutationOutcomeIntegrity(input.assistantText, {
		toolExecutions: input.toolExecutions,
		unfulfilledOutcomes
	});
	let guard = applyFinalizationGuard({
		finalAssistantText: integrityText,
		assistantText: input.assistantText,
		toolExecutions: input.toolExecutions,
		mutationRequested,
		unfulfilledOutcomes,
		providerFinishedReason: input.finishedReason
	});
	let guardedAssistantText = guard.applied ? guard.text : integrityText;
	// A failed continuation can leave only successful write receipts: those receipts
	// prove the saved changes, but not completion of the whole request. Preserve the
	// host's explicit partial outcome even when the batch lane declared no contract.
	// Do not infer disclosure from words such as "pending" in task titles or content.
	if (
		input.finishedReason === 'mutation_unfulfilled' &&
		mutationRequested &&
		// A detailed disclosure already names the unconfirmed outcomes. Reserve
		// the generic notice for turns with no such host-rendered disclosure.
		!(
			unfulfilledOutcomes.length &&
			integrityText !== input.assistantText &&
			guardedAssistantText === integrityText
		) &&
		!guardedAssistantText.includes(UNFULFILLED_TURN_NOTICE)
	) {
		guardedAssistantText = [guardedAssistantText.trim(), UNFULFILLED_TURN_NOTICE]
			.filter(Boolean)
			.join('\n\n');
		guard = {
			...guard,
			applied: true,
			text: guardedAssistantText,
			reason: guard.reason ?? 'incomplete_mutation_after_reads',
			finishedReason: 'mutation_unfulfilled'
		};
	}
	const finishedReason =
		guard.finishedReason && input.finishedReason === 'stop'
			? guard.finishedReason
			: input.finishedReason;
	const correctionDelta = groundCorrectionDelta(
		buildCorrectionDelta(input.assistantText, guardedAssistantText),
		input.groundCorrection
	);
	// Stream text is append-only. When a terminal guard replaces an already-emitted
	// answer, the correction is appended rather than substituted, so finalization
	// must persist the exact resulting stream prefix as well.
	const assistantText =
		correctionDelta === null ? input.assistantText : `${input.assistantText}${correctionDelta}`;

	return {
		assistantText,
		finishedReason,
		correctionDelta,
		finalizationGuard: guard.applied ? guard : null
	};
}

/** Link polish only: a failure or an empty result keeps the disclosure exactly as built. */
function groundCorrectionDelta(
	delta: string | null,
	ground: ((text: string) => string) | undefined
): string | null {
	if (delta === null || !ground) return delta;
	try {
		const grounded = ground(delta);
		return grounded.trim() ? grounded : delta;
	} catch {
		return delta;
	}
}

function buildCorrectionDelta(emittedText: string, finalText: string): string | null {
	const emitted = emittedText.trim();
	const final = finalText.trim();
	if (!final || final === emitted) return null;
	if (!emitted) return final;
	if (final.startsWith(emitted)) {
		const remainder = final.slice(emitted.length);
		return remainder.trim() ? remainder : null;
	}
	return `\n\n${final}`;
}

/**
 * Pair every unfulfilled declared outcome with the ids the contract matcher
 * could not match, named by title when any tool result in this turn carried
 * one. Titles come only from durable tool evidence, never from prose.
 */
function collectUnfulfilledOutcomeDisclosures(
	contract: TurnContract | null,
	toolExecutions: FastToolExecution[],
	finishedReason: string
): UnfulfilledMutationOutcomeDisclosureV1[] {
	if (!contract) return [];
	const resolution = resolveRequestExpectationOutcome({
		contract,
		toolExecutions,
		finishedReason
	});
	if (resolution.fulfilled) return [];
	const outcomesById = new Map(contract.outcomes.map((outcome) => [outcome.id, outcome]));
	let titles: Map<string, string> | null = null;
	const disclosures: UnfulfilledMutationOutcomeDisclosureV1[] = [];
	for (const result of resolution.outcomes) {
		if (result.fulfilled) continue;
		const outcome = outcomesById.get(result.id);
		if (!outcome) continue;
		titles ??= collectEntityTitlesFromToolExecutions(toolExecutions);
		disclosures.push({
			action: outcome.action,
			entityKind: outcome.entityKind,
			...(outcome.description ? { description: outcome.description } : {}),
			declaredTargetCount: outcome.targetIds.length,
			completedTargetCount: result.matchedEffects,
			requiredEffects: result.requiredEffects,
			missingTargets: result.missingTargetIds.map((id) => ({
				id,
				title: titles?.get(id) ?? null
			}))
		});
	}
	return disclosures;
}

const MAX_TITLE_WALK_DEPTH = 6;
const MAX_TITLE_ENTRIES = 2000;

function collectEntityTitlesFromToolExecutions(
	toolExecutions: FastToolExecution[]
): Map<string, string> {
	const titles = new Map<string, string>();
	for (const execution of toolExecutions) {
		if (execution.result.success !== true) continue;
		collectEntityTitles(execution.result.result, titles, 0);
		if (titles.size >= MAX_TITLE_ENTRIES) break;
	}
	return titles;
}

function collectEntityTitles(payload: unknown, titles: Map<string, string>, depth: number): void {
	if (!payload || typeof payload !== 'object' || depth > MAX_TITLE_WALK_DEPTH) return;
	if (titles.size >= MAX_TITLE_ENTRIES) return;
	if (Array.isArray(payload)) {
		for (const item of payload) collectEntityTitles(item, titles, depth + 1);
		return;
	}
	const record = payload as Record<string, unknown>;
	const id = typeof record.id === 'string' ? record.id.trim() : '';
	const title =
		typeof record.title === 'string'
			? record.title.trim()
			: typeof record.name === 'string'
				? record.name.trim()
				: '';
	if (id && title && !titles.has(id)) titles.set(id, title);
	for (const nested of Object.values(record)) {
		if (nested && typeof nested === 'object') collectEntityTitles(nested, titles, depth + 1);
	}
}
