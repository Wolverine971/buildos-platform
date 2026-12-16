// apps/worker/src/workers/agentic-chat/provider/turn-state.ts
import { CROSS_PROJECT_CREATE_TOOLS } from '../shared/project-create-destination';

import type { ProjectFollowUp } from '@buildos/agentic-chat-runtime/context';
import { DEFAULT_ORCHESTRATION_TOKEN_BUDGET } from '@buildos/shared-types';
import {
	APPROVE_MUTATION_BATCH_REVIEW_TOOL_NAME,
	DECLARE_READ_ONLY_TURN_TOOL_NAME,
	REQUEST_PROPOSAL_REVISION_TOOL_NAME,
	REQUEST_TURN_CLARIFICATION_TOOL_NAME
} from '@buildos/agentic-chat-runtime/catalog';
import {
	AGENTIC_CHAT_FLAGGED_WEB_CONTENT_SOURCE_V1,
	ContextGatheringLedger,
	type FastToolExecution,
	type LoadedTaskSchedule,
	type MutationBatch,
	type MutationReviewFinding,
	NO_CHANGES_SAVED_NOTICE,
	type ToolValidationIssue,
	type TurnContract,
	agenticChatReadCarriesFlaggedWebContentV1,
	agenticChatReadIngestsExternalContentV1,
	agenticChatWriteIngestsExternalContentV1,
	buildAgenticChatCompletionReceiptV1,
	buildCleanupManifest,
	buildMutationBatch,
	buildRoundToolPattern,
	buildWriteLedger,
	collectEntityTitles,
	describePendingCleanupItems,
	doesToolExecutionRequireUserAction,
	extractContextShiftPayload,
	extractReviewedRequestExpectation,
	isAgenticChatRequestFulfilledV1,
	isBuildRequestProjectCreateArgs,
	isControlToolName,
	isPendingProposalCardExecution,
	mutationBatchSha256,
	parseRequestExpectation,
	renderAlreadySatisfiedCleanupItems,
	requestExpectationsMatch,
	serializeMutationBatchForReview,
	serializeTurnContractForDeclaration
} from '@buildos/agentic-chat-runtime/loop';
import {
	AgenticChatProviderExecutionError,
	type AgenticChatProviderInputV1,
	type AgenticChatProviderStepV1,
	type AgenticChatProviderToolRoundInputV1,
	type AgenticChatProviderUsageV1,
	type AgenticChatTurnProviderToolV1,
	type AgenticChatTurnProviderRequestV1 as ClientRequest
} from './contracts';
import type { AgenticChatProviderCapacityLeaseV1 } from './provider-capacity';
import type { AgenticChatReadToolExecutionV1 } from '../tools/tool-execution';
import { reviewedAgenticChatMutationSpecV1 } from '../mutations/tool-catalog';
import { isSharedDocumentEditCard } from '../mutations/shared-document-edit';
import {
	type ClarificationRender,
	type PendingProposalRevision,
	readClarificationRender,
	readProposalRevision
} from './review/decision-handling';
import {
	buildPostSemanticDispositionRequest,
	isSemanticDispositionToolName
} from './review/disposition';
import {
	buildMutationBatchRevisionRequest,
	formatSavedTaskDependenciesForReview
} from './review/mutation-batch';
import { TurnWriteCommissionLedger } from './review/review-telemetry';
import {
	type AgenticChatFeedbackToolCall as NormalizedProviderToolCall,
	completedProviderCallToChatToolCall,
	feedbackToChatToolResult,
	isFailedToolFeedback,
	isMutationFeedback,
	memoizeCompletedRead,
	resolveMemoServedExecution,
	validateToolFeedback
} from './feedback';
import { providerError } from './protocol';
import { linkRawRecordIds } from './record-id-links';
import { groundAssistantRecordLinks } from './record-links';
import type { DocumentEditPreviewV1 } from './document-edit-preview';
import type { TableEditPreviewV1 } from './table-edit-preview';
import { TurnCreateReplayGuard, createReplayRepairInstruction } from './create-replay';
import {
	type SurfaceRepairContext,
	buildPartialMutationBatchSynthesisInstruction,
	buildProviderPassBudgetSynthesisInstruction,
	buildValidationRepairExhaustedSynthesisInstruction,
	buildBuildRequestClosingInstruction,
	cleanReceiptText,
	renderDirectWriteReceipt,
	renderConfirmedChanges,
	savedAssistantWrittenDocumentText,
	renderOutputBudgetFailure,
	renderWriteReceiptFallback
} from './repair-policy';
import {
	appendSystemInstruction,
	buildContinuationRequest,
	forceToolFreeRequest,
	type ActingPromptUsage,
	projectedContextUsage,
	latestToolPayloadChars
} from './request-builders';
import type { CompletedProviderToolCall } from './stream-tool-calls';
import {
	type TurnPhase,
	type TurnPhaseEvent,
	dispositionPending,
	nextTurnPhase
} from './turn-phase';
import { rejectUnapprovedMutations } from './validation';
import {
	type DirectWriteRouteContext,
	assessDirectWriteBatch,
	collectAttachedProjectAssetIds,
	collectReadResultEntityRefs,
	normalizeId,
	selectSingleHitEntityIds
} from './write-routing';

// A reviewer may return a flawed proposal to the acting model at most twice
// per turn. The review after the last allowed revision offers only approve /
// read-only / clarify, so a model that cannot correct itself still ends with
// the user, not in a loop. One revision proved too few: the first correction
// routinely fixes shape (lumped targets) and a second small flaw then had
// nowhere to go but the user.
export const MAX_REVISIONS_PER_TURN = 2;
// Hard ceiling on the acting side's model calls in one turn, counted at the
// single provider-pass entry (acting passes, repairs, synthesis). Per-lane caps
// still bounded a turn only in combination with the wall-clock deadline:
// independently bounded ladders multiplied out to roughly eleven paid passes.
// At the ceiling the turn takes the forced-synthesis path and answers with an
// honest partial.
export const MAX_PROVIDER_PASSES_PER_TURN = 12;
// Independent reviews are counted on their own. The acting model does not
// choose them, and when they shared the ceiling above, four reviews took a
// third of a turn that then ran out with nine documents unsaved (session
// c1f7a305, 2026-12-03). The separate ceiling still bounds a revise-and-review
// loop; at either ceiling the turn takes the forced-synthesis path.
export const MAX_REVIEW_PASSES_PER_TURN = 8;
const REVIEW_PASS_ROLES: ReadonlySet<string> = new Set([
	'contract_review',
	'mutation_review',
	'research_review'
]);

export type PendingToolRound = {
	calls: readonly NormalizedProviderToolCall[];
	usage: AgenticChatProviderUsageV1 | null;
};

export type ToolRoundStreamState = {
	turnRunId: string;
	/** The immutable admitted turn: claim, timing baseline, and request context. */
	readonly executionInput: AgenticChatProviderInputV1['executionInput'];
	release(): void;
	getAdmittedTools(): readonly AgenticChatTurnProviderToolV1[];
	recordActingPromptUsage(request: ClientRequest, tokens: number): void;
	setPendingToolRound(value: PendingToolRound): void;
	/** Count one model call at the single provider-pass entry; reviews count on their own. */
	recordProviderPass(logicalRound: number, passRole?: string): void;
	prepareOutputBudget(request: ClientRequest): ClientRequest;
	recordOutputBudgetPressure(): void;
	claimOutputBudgetRecovery(): boolean;
	/** Whether the turn's one output-budget recovery is still unclaimed. */
	canClaimOutputBudgetRecovery(): boolean;
	/** The turn has spent its whole provider-pass budget; only synthesis remains. */
	providerPassBudgetExhausted(): boolean;
	/** Receipt-grounded instruction for the answer that ends a capped turn. */
	buildProviderPassBudgetInstruction(): string;
	renderWriteReceiptFallback(introduction?: string): string | null;
	renderOutputBudgetFailure(): string;
	buildValidationRepairExhaustedInstruction(
		rejected: readonly { toolName: string; errors: readonly string[] }[]
	): string;
	markToolRoundCompleted(): void;
	setCurrentRequest(value: ClientRequest): void;
	/** Global turns: where new records can be filed, so the write receipt names each home. */
	setWriteHomes(value: ReadonlyMap<string, string>): void;
	resolveMemoServed(call: CompletedProviderToolCall): AgenticChatReadToolExecutionV1 | null;
	/** The phase the acting model is in, for the one-shot surface repair. */
	getSurfaceRepairContext(): SurfaceRepairContext;
	/** Record an executed event in the turn state machine. */
	advance(event: TurnPhaseEvent): void;
	/**
	 * Hold a complex write batch for SHA-bound review. Returns the held batch
	 * and its digest, or null when the batch takes the direct lane or no
	 * reviewer exists.
	 */
	takeWithheldMutationBatch(
		request: ClientRequest,
		calls: readonly CompletedProviderToolCall[]
	):
		| { batch: MutationBatch; sha256: string }
		| { replayRepair: ClientRequest }
		| { replayRefusal: true; fallback: string; finishedReason: 'stop' | 'mutation_unfulfilled' }
		| null;
	getHeldMutationBatch(): {
		batch: MutationBatch;
		calls: readonly CompletedProviderToolCall[];
		sha256: string;
	} | null;
	getBatchRevisionCount(): number;
	getWriteRoute(): ClientRequest['writeRoute'];
	savedTaskDependenciesForReview(batch: MutationBatch): string | null;
	/** Tools that read externally authored content earlier in this turn (S1). */
	getExternalContentSources(): ReadonlySet<string>;
	/**
	 * A shared-document confirm card or a proposal card (tasker 122) is out
	 * and waiting for the user's click. The one definition every card-aware
	 * rule reads: completion checks, the unsaved-change notice, the write
	 * hold, and the commission shadow log.
	 */
	awaitingUserCard(): boolean;
	/**
	 * AGENTIC_CHAT_HOLD_UNCOMMISSIONED_WRITES: keep these mutation schemas off
	 * every acting surface for the rest of the turn. Never applied once a card
	 * is out.
	 */
	holdWriteTools(toolNames: readonly string[]): void;
	/** The turn's write-commission shadow log (S5); content-free. */
	readonly writeCommission: TurnWriteCommissionLedger;
	/**
	 * Host receipt for a prose finish on a turn the schema selector judged to
	 * need a write, when no write ran and no disposition was taken. Structure
	 * only: the prose is never read.
	 */
	takeUnsavedCommissionNotice(request: ClientRequest): string | null;
	getRequestExpectation(): TurnContract | null;
	takeRequestCompletionContinuation(request: ClientRequest): ClientRequest | null;
	getRequestCompletionFallback(answer?: string): string | null;
	projectFollowUpForReply(): {
		progress: ProjectFollowUp;
		createdFacts?: Record<string, string>;
	} | null;
	nextFollowUpRound(): number;
	validateApprovedMutations(calls: readonly CompletedProviderToolCall[]): ToolValidationIssue[];
	/** Scheduling values this turn's reads loaded, so a no-op reschedule fails validation. */
	getLoadedTaskSchedules(): ReadonlyMap<string, LoadedTaskSchedule>;
	/** Verified document-edit previews by provider call id, for the batch reviewer. */
	recordDocumentEditPreviews(previews: ReadonlyMap<string, DocumentEditPreviewV1>): void;
	getDocumentEditPreviews(): ReadonlyMap<string, DocumentEditPreviewV1>;
	/** Verified table row-batch previews by provider call id (BuildOS Tables). */
	recordTableEditPreviews(previews: ReadonlyMap<string, TableEditPreviewV1>): void;
	getTableEditPreviews(): ReadonlyMap<string, TableEditPreviewV1>;
	/**
	 * The one way a pass emits prose. Text from different passes is one reply
	 * to the user, so the first text of a pass is separated from the previous
	 * pass's text when that ended mid-line (an answer + a host notice). The
	 * turn's first text drops its leading whitespace. Callers never pass text
	 * that is only whitespace.
	 */
	textDelta(
		text: string,
		continuesPass: boolean
	): Extract<AgenticChatProviderStepV1, { type: 'text_delta' }>;
};

/**
 * The lane that streams after a completed tool round. The state decides; the
 * coordinator owns every stream, so it maps each lane onto its generator.
 */
export type ToolRoundContinuation =
	| {
			lane: 'acting_pass';
			request: ClientRequest;
			usage: AgenticChatProviderUsageV1 | null;
	  }
	| {
			lane: 'review_exhaustion';
			usage: AgenticChatProviderUsageV1 | null;
			/** Tool names of the batch the reviewer kept rejecting. */
			heldToolNames: readonly string[];
			reason: string;
			findings?: MutationReviewFinding[];
	  }
	| {
			lane: 'approved_batch_execution';
			request: ClientRequest;
			calls: readonly CompletedProviderToolCall[];
			usage: AgenticChatProviderUsageV1 | null;
	  }
	| {
			lane: 'forced_synthesis';
			request: ClientRequest;
			usage: AgenticChatProviderUsageV1 | null;
			clarification: ClarificationRender | null;
	  }
	/** An independent reviewer requested only a receipt and the ledger verifies its checklist. */
	| { lane: 'reviewed_write_receipt'; text: string; usage: AgenticChatProviderUsageV1 | null };

export type ProviderTurnStateInit = {
	/**
	 * The base request built at preparation (turn identity and surface context).
	 * The opening pass sends it; it is the continuation base until it changes.
	 */
	baseRequest: ClientRequest;
	admittedTools: readonly AgenticChatTurnProviderToolV1[];
	executionInput: AgenticChatProviderInputV1['executionInput'];
	/** The capacity reservation this invocation holds until release. */
	lease: AgenticChatProviderCapacityLeaseV1;
	/** A distinct reviewer lane exists for this turn. */
	semanticReviewRequired: boolean;
	maxProviderRounds: number;
	orchestrationTokenBudget?: number;
};

type HeldMutationBatch = {
	batch: MutationBatch;
	calls: readonly CompletedProviderToolCall[];
	sha256: string;
};

/**
 * Everything one prepared provider invocation knows about its turn: the phase
 * machine, batch review bindings, read evidence, the write
 * ledger, and the round and pass counters. The coordinator creates one per
 * invocation and hands it to every stream as `ToolRoundStreamState`; tool-round
 * completion (`completeToolRound`) returns the next lane to stream.
 */
export class ProviderTurnState implements ToolRoundStreamState {
	readonly turnRunId: string;
	readonly executionInput: AgenticChatProviderInputV1['executionInput'];

	private readonly baseRequest: ClientRequest;
	// The admitted surface as prepared. Every acting surface reads it through
	// `admittedTools`, which drops schemas the uncommissioned-write hold took
	// off this turn, so no later pass, repair, or gate can re-offer them.
	private readonly preparedAdmittedTools: readonly AgenticChatTurnProviderToolV1[];
	private heldWriteToolNames: ReadonlySet<string> = new Set();
	readonly writeCommission = new TurnWriteCommissionLedger();
	private readonly lease: AgenticChatProviderCapacityLeaseV1;
	private readonly semanticReviewRequired: boolean;
	private readonly maxProviderRounds: number;

	private released = false;
	private streamed = false;
	private pendingToolRound: PendingToolRound | null = null;
	private toolRoundCompleted = false;
	private currentRequest: ClientRequest;
	private nextProviderRound = 2;
	private readOnlyRoundCount = 0;
	private providerPassCount = 0;
	private reviewPassCount = 0;
	private highestProviderRound = 0;
	// True when the last prose emitted to the user ended without whitespace
	// (AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08 F15).
	private emittedTextOwesSeparator = false;
	private emittedText = false;
	// Where the acting model is in the turn. Every precondition below is a
	// phase check; the batch lane keeps only the SHA-bound data next to it.
	private phase: TurnPhase = 'opening';
	private pendingProposalRevision: PendingProposalRevision | null = null;
	// SHA-bound batch approval (Decision 1). The exact calls the acting model
	// proposed are held here while the reviewer judges them, and the SAME
	// call objects execute on approval — nothing is re-proposed, so the
	// executed arguments are the approved arguments by construction (F08).
	private heldMutationBatch: HeldMutationBatch | null = null;
	private pendingBatchReviewSha256: string | null = null;
	private approvedMutationBatch: MutationBatch | null = null;
	// Digests of batches this turn already executed. A re-proposal of
	// the same bytes is a replay, never a new proposal (2026-09-22 gate, case 1).
	private readonly executedMutationBatchShas = new Set<string>();
	private readonly createReplayGuard = new TurnCreateReplayGuard();
	private createReplayRepairUsed = false;
	private rejectedMutationBatch: MutationBatch | null = null;
	private reviewedBatchExecuted = false;
	private reviewedReceiptOnly = false;
	private reviewedAnswerRequired = false;
	// Mixed proposals drop their non-mutations before review. Their missing
	// results cannot appear in the ledger, but the actor may still owe them.
	private withheldNonMutationCalls = false;
	private writeRoute: ClientRequest['writeRoute'];
	private requestCompletionContinuationUsed = false;
	private requestExpectation: TurnContract | null = null;
	private childCreateFailures: string[] = [];
	private batchRevisionCount = 0;
	private outputBudgetPressure = false;
	private outputBudgetRecoveryUsed = false;
	// Every completed tool round this turn: the write ledger, the reviewer's
	// request expectation, and the create-replay guard all read it.
	private readonly turnToolExecutions: FastToolExecution[] = [];
	// Ids that a read this turn returned as the only entity of their kind
	// (id → kind). Together with the focus entity and the ids the user typed,
	// these are the targets the direct lane may update without a reviewer.
	private readonly turnResolvedEntityIds = new Map<string, string>();
	// Every entity any read returned this turn (id → kind). A user-typed id is
	// trusted only in combination with this: the message proves the words, the
	// read proves the row.
	private readonly turnSeenEntityIds = new Map<string, string>();
	// Scheduling values the turn's reads actually loaded (task id → due/start).
	// A reschedule to one of these changes nothing, so it is rejected before
	// execution instead of succeeding and being reported as a move.
	private readonly turnTaskSchedules = new Map<string, LoadedTaskSchedule>();
	// S1: tools that put externally authored content (email, web, Google
	// Calendar events) in front of the model this turn. Unlike the read
	// evidence above, a write never clears it: injected text stays in the
	// conversation for the rest of the turn, so every later write is reviewed.
	private readonly externalContentSources = new Set<string>();
	private readonly documentEditPreviews = new Map<string, DocumentEditPreviewV1>();
	private readonly tableEditPreviews = new Map<string, TableEditPreviewV1>();
	private readonly currentUserMessage: unknown;
	// Images the user attached to this message: a structured selection, so
	// naming/filing one of them needs no reviewer (write-routing).
	private readonly attachedAssetIds: Set<string>;
	// The executor clears this memo as soon as any call reaches the write
	// boundary (successful or not), matching the legacy invalidation fence.
	private readonly turnReadMemo = new Map<string, AgenticChatReadToolExecutionV1>();
	private readonly contextGatheringLedger = new ContextGatheringLedger();
	private readonly orchestrationTokenBudget: number;
	private measuredActingPrompt?: ActingPromptUsage;

	constructor(init: ProviderTurnStateInit) {
		this.baseRequest = init.baseRequest;
		this.turnRunId = init.baseRequest.turnRunId;
		this.executionInput = init.executionInput;
		this.preparedAdmittedTools = init.admittedTools;
		this.lease = init.lease;
		this.semanticReviewRequired = init.semanticReviewRequired;
		this.maxProviderRounds = init.maxProviderRounds;
		this.currentRequest = init.baseRequest;
		this.currentUserMessage = init.executionInput.requestPayload.message;
		this.attachedAssetIds = collectAttachedProjectAssetIds(
			init.executionInput.requestPayload.attachments
		);
		this.orchestrationTokenBudget =
			init.orchestrationTokenBudget ?? DEFAULT_ORCHESTRATION_TOKEN_BUDGET;
	}

	/** Claim the single opening stream of this invocation. */
	claimOpeningStream(): void {
		if (this.released) {
			throw new AgenticChatProviderExecutionError(
				'provider_invocation_released',
				'unknown',
				'Agentic Chat provider invocation was released before streaming'
			);
		}
		if (this.streamed) {
			throw new AgenticChatProviderExecutionError(
				'provider_invocation_reused',
				'unknown',
				'Agentic Chat provider invocation is single-use'
			);
		}
		this.streamed = true;
	}

	release(): void {
		if (this.released) return;
		this.released = true;
		this.lease.release();
	}

	getAdmittedTools(): readonly AgenticChatTurnProviderToolV1[] {
		return this.admittedTools;
	}

	private get admittedTools(): readonly AgenticChatTurnProviderToolV1[] {
		if (this.heldWriteToolNames.size === 0) return this.preparedAdmittedTools;
		return this.preparedAdmittedTools.filter(
			(tool) => !this.heldWriteToolNames.has(tool.function.name)
		);
	}

	holdWriteTools(toolNames: readonly string[]): void {
		// Same gate as every card-aware rule: a turn whose card is out is never
		// reshaped or retried. The hold only ever runs on the opening pass,
		// before any card exists; this keeps that true by construction.
		if (this.awaitingUserCard()) return;
		const held = toolNames.filter((name) => reviewedAgenticChatMutationSpecV1(name) !== null);
		if (held.length === 0) return;
		this.heldWriteToolNames = new Set([...this.heldWriteToolNames, ...held]);
	}

	advance(event: TurnPhaseEvent): void {
		this.phase = nextTurnPhase(this.phase, event);
	}

	// Read evidence and the read memo share one lifetime. Both describe the
	// world before this turn's writes, so a write invalidates both: a stale
	// single-hit id must not authorize a second unreviewed direct write after
	// the row it described has already changed.
	clearTurnReadEvidence(): void {
		this.turnReadMemo.clear();
		this.turnResolvedEntityIds.clear();
		this.turnSeenEntityIds.clear();
		this.turnTaskSchedules.clear();
	}

	recordActingPromptUsage(request: ClientRequest, tokens: number): void {
		this.measuredActingPrompt = { request, tokens };
	}

	setPendingToolRound(value: PendingToolRound): void {
		this.pendingToolRound = value;
		for (const call of value.calls) {
			if (call.name === REQUEST_PROPOSAL_REVISION_TOOL_NAME) {
				// Only the batch reviewer can return a proposal, and only while a
				// batch is held. Without one, completeToolRound fails closed on the
				// missing rejected batch.
				this.pendingProposalRevision = readProposalRevision(call.arguments);
				if (!this.heldMutationBatch) continue;
				// The held calls are void. The actor proposes new ones with the
				// reviewer's reason in hand and they are reviewed again; the
				// reviewer never authors calls, so it cannot corrupt the
				// arguments it rejected (F04).
				this.rejectedMutationBatch = this.heldMutationBatch.batch;
				this.heldMutationBatch = null;
				this.pendingBatchReviewSha256 = null;
				this.approvedMutationBatch = null;
				this.batchRevisionCount += 1;
				this.advance({ type: 'review', decision: 'revise_batch' });
				continue;
			}
			if (call.name === REQUEST_TURN_CLARIFICATION_TOOL_NAME) {
				this.heldMutationBatch = null;
				this.pendingBatchReviewSha256 = null;
				this.approvedMutationBatch = null;
				this.advance({ type: 'disposition', decision: 'clarification' });
				continue;
			}
			if (call.name === DECLARE_READ_ONLY_TURN_TOOL_NAME) {
				this.advance({ type: 'review', decision: 'read_only' });
			}
		}
	}

	getLoadedTaskSchedules(): ReadonlyMap<string, LoadedTaskSchedule> {
		return this.turnTaskSchedules;
	}

	recordDocumentEditPreviews(previews: ReadonlyMap<string, DocumentEditPreviewV1>): void {
		for (const [callId, preview] of previews) this.documentEditPreviews.set(callId, preview);
	}

	getDocumentEditPreviews(): ReadonlyMap<string, DocumentEditPreviewV1> {
		return this.documentEditPreviews;
	}

	recordTableEditPreviews(previews: ReadonlyMap<string, TableEditPreviewV1>): void {
		for (const [callId, preview] of previews) this.tableEditPreviews.set(callId, preview);
	}

	getTableEditPreviews(): ReadonlyMap<string, TableEditPreviewV1> {
		return this.tableEditPreviews;
	}

	groundRecordLinks(text: string): string {
		const sources = {
			contextPayload: this.executionInput.artifact.prepared.contextPayload,
			recordIndexes: this.currentRequest.recordIndexes,
			executions: this.turnToolExecutions
		};
		const grounded = groundAssistantRecordLinks(text, sources);
		// A raw project, task or document ID becomes a link that shows the record's
		// name. Whatever that step writes is then held to the same link check.
		const linked = linkRawRecordIds(grounded, sources);
		return linked === grounded ? grounded : groundAssistantRecordLinks(linked, sources);
	}

	textDelta(
		text: string,
		continuesPass: boolean
	): Extract<AgenticChatProviderStepV1, { type: 'text_delta' }> {
		// Models often open a reply with blank lines; the reply itself should not.
		const opened = this.emittedText ? text : text.replace(/^\s+/, '');
		const separated =
			!continuesPass && this.emittedTextOwesSeparator && !/^\s/.test(opened)
				? `\n\n${opened}`
				: opened;
		this.emittedText = true;
		this.emittedTextOwesSeparator = !/\s$/.test(separated);
		return { type: 'text_delta', text: separated };
	}

	recordProviderPass(logicalRound: number, passRole?: string): void {
		if (passRole && REVIEW_PASS_ROLES.has(passRole)) this.reviewPassCount += 1;
		else this.providerPassCount += 1;
		this.highestProviderRound = Math.max(this.highestProviderRound, logicalRound);
	}

	prepareOutputBudget(request: ClientRequest): ClientRequest {
		return this.outputBudgetPressure ? { ...request, reasoningEffort: 'none' } : request;
	}

	recordOutputBudgetPressure(): void {
		this.outputBudgetPressure = true;
	}

	claimOutputBudgetRecovery(): boolean {
		if (this.outputBudgetRecoveryUsed) return false;
		this.outputBudgetRecoveryUsed = true;
		return true;
	}

	canClaimOutputBudgetRecovery(): boolean {
		return !this.outputBudgetRecoveryUsed;
	}

	providerPassBudgetExhausted(): boolean {
		return (
			this.providerPassCount >= MAX_PROVIDER_PASSES_PER_TURN ||
			this.reviewPassCount >= MAX_REVIEW_PASSES_PER_TURN
		);
	}

	renderWriteReceiptFallback(introduction?: string): string | null {
		const unfinished = this.unfinishedContractOutcomeDescriptions();
		const receipt = renderWriteReceiptFallback(
			buildWriteLedger(this.turnToolExecutions),
			unfinished,
			introduction
		);
		const manifest = this.requestExpectation
			? buildCleanupManifest({
					contract: this.requestExpectation,
					toolExecutions: this.turnToolExecutions
				})
			: null;
		const alreadySatisfied = manifest ? renderAlreadySatisfiedCleanupItems(manifest) : null;
		if (!receipt && alreadySatisfied)
			return [
				'No new saved changes are confirmed.',
				alreadySatisfied,
				...(unfinished.length
					? [`Still pending:\n\n${unfinished.map((item) => `- ${item}`).join('\n')}`]
					: []),
				'No further work is running.'
			].join('\n\n');
		return [receipt, alreadySatisfied].filter(Boolean).join('\n\n') || null;
	}

	renderOutputBudgetFailure(): string {
		const failure = renderOutputBudgetFailure(
			buildWriteLedger(this.turnToolExecutions),
			this.unfinishedContractOutcomeDescriptions()
		);
		const manifest = this.requestExpectation
			? buildCleanupManifest({
					contract: this.requestExpectation,
					toolExecutions: this.turnToolExecutions
				})
			: null;
		const alreadySatisfied = manifest ? renderAlreadySatisfiedCleanupItems(manifest) : null;
		return [failure, alreadySatisfied].filter(Boolean).join('\n\n');
	}

	buildProviderPassBudgetInstruction(): string {
		return buildProviderPassBudgetSynthesisInstruction(
			buildWriteLedger(this.turnToolExecutions),
			this.unfinishedContractOutcomeDescriptions()
		);
	}

	buildValidationRepairExhaustedInstruction(
		rejected: readonly { toolName: string; errors: readonly string[] }[]
	): string {
		return buildValidationRepairExhaustedSynthesisInstruction(
			buildWriteLedger(this.turnToolExecutions),
			this.unfinishedContractOutcomeDescriptions(),
			rejected
		);
	}

	markToolRoundCompleted(): void {
		this.toolRoundCompleted = true;
	}

	setCurrentRequest(value: ClientRequest): void {
		this.currentRequest = value;
	}

	/** Global turns: where new records can be filed, so the write receipt names each home. */
	private writeHomes: ReadonlyMap<string, string> | undefined;
	setWriteHomes(value: ReadonlyMap<string, string>): void {
		this.writeHomes = value;
	}

	resolveMemoServed(call: CompletedProviderToolCall): AgenticChatReadToolExecutionV1 | null {
		return resolveMemoServedExecution(this.turnReadMemo, call);
	}

	getSurfaceRepairContext(): SurfaceRepairContext {
		return { phase: this.phase };
	}

	/**
	 * Hold a complex write for SHA-bound review. The proposal IS the artifact
	 * under review: the acting model is never asked to re-express calls it
	 * already wrote, nor to write them a second time after approval.
	 */
	takeWithheldMutationBatch(
		value: ClientRequest,
		calls: readonly CompletedProviderToolCall[]
	):
		| { batch: MutationBatch; sha256: string }
		| { replayRepair: ClientRequest }
		| { replayRefusal: true; fallback: string; finishedReason: 'stop' | 'mutation_unfulfilled' }
		| null {
		if (!this.semanticReviewRequired) return null;
		if (
			!(
				dispositionPending(this.phase) ||
				this.phase === 'batch_withheld' ||
				this.phase === 'mutating'
			) ||
			!calls.some((call) => reviewedAgenticChatMutationSpecV1(call.name))
		) {
			return null;
		}
		const assessment = assessDirectWriteBatch(calls, this.directWriteContext(value));
		if (this.executedMutationBatchShas.size === 0 && assessment.kind === 'simple') {
			return null;
		}
		// Only reviewed mutations are held. A batch that mixes reads with
		// writes cannot execute atomically after approval, so the reads
		// are dropped and the model may re-issue them next round.
		const mutationCalls = calls.filter((call) => reviewedAgenticChatMutationSpecV1(call.name));
		const batch = buildMutationBatch(mutationCalls);
		const sha256 = mutationBatchSha256(batch);
		const repeats = this.createReplayGuard.find(mutationCalls);
		const exactBatchReplay = this.executedMutationBatchShas.has(sha256);
		const onlySavedBatch = exactBatchReplay && calls.length === mutationCalls.length;
		const onlySavedCreates =
			repeats.length === calls.length &&
			repeats.every((repeat) => repeat.exactSavedReplay) &&
			new Set(repeats.map((repeat) => repeat.attempts[0]!.callId)).size === calls.length;
		if (exactBatchReplay || repeats.length > 0) {
			const ledger = buildWriteLedger(this.turnToolExecutions);
			const unconfirmed = ledger.some((entry) => entry.status !== 'success');
			// A changed create is a collision, not proof the changed fields
			// were saved. A mixed batch is withheld intact so call_ref/after
			// cannot bind to a removed call. One correction can reuse saved
			// IDs and submit only the still-needed work for fresh review.
			if (
				repeats.length > 0 &&
				((!onlySavedBatch && !onlySavedCreates) || !this.reviewedBatchExecuted) &&
				!unconfirmed &&
				!this.createReplayRepairUsed
			) {
				this.createReplayRepairUsed = true;
				return {
					replayRepair: appendSystemInstruction(
						{
							...value,
							messages: [
								...value.messages,
								{
									role: 'assistant',
									content: `Previous withheld proposal (unexecuted, not authorization or a receipt):\n${JSON.stringify(serializeMutationBatchForReview(buildMutationBatch(calls)))}`
								}
							],
							logicalProviderRound: value.logicalProviderRound + 1,
							providerAttempt: undefined,
							passRole: 'repair',
							repairReason: { kind: 'repeated_saved_proposal' },
							toolChoice: 'auto'
						},
						createReplayRepairInstruction(repeats)
					)
				};
			}
			const unfinished = this.unfinishedContractOutcomeDescriptions();
			if (!onlySavedBatch && !onlySavedCreates) {
				unfinished.push(
					'The new or changed actions in the repeated proposal were not executed.'
				);
			}
			const partial = unconfirmed || unfinished.length > 0;
			const introduction = partial
				? 'I stopped a repeated attempt. Some requested work is not confirmed complete. These changes were saved:'
				: 'Those changes were already saved earlier in this turn, so nothing was repeated:';
			return {
				replayRefusal: true,
				finishedReason: partial ? 'mutation_unfulfilled' : 'stop',
				fallback:
					renderWriteReceiptFallback(ledger, unfinished, introduction) ??
					'I stopped a repeated attempt. No saved changes are confirmed. Check the affected items before retrying; no further work is running.'
			};
		}
		this.heldMutationBatch = { batch, calls: mutationCalls, sha256 };
		this.withheldNonMutationCalls ||= mutationCalls.length !== calls.length;
		this.writeRoute = {
			reason:
				assessment.kind === 'contract_required'
					? assessment.reason
					: 'reviewed_turn_continuation',
			tools: [...new Set(mutationCalls.map((call) => call.name))].sort(),
			count: mutationCalls.length,
			batchSha256: sha256
		};
		this.pendingBatchReviewSha256 = sha256;
		this.advance({ type: 'withhold_batch' });
		return { batch, sha256 };
	}

	getHeldMutationBatch(): HeldMutationBatch | null {
		return this.heldMutationBatch;
	}

	getBatchRevisionCount(): number {
		return this.batchRevisionCount;
	}

	getWriteRoute(): ClientRequest['writeRoute'] {
		return this.writeRoute;
	}

	savedTaskDependenciesForReview(batch: MutationBatch): string | null {
		return formatSavedTaskDependenciesForReview(batch, this.turnToolExecutions);
	}

	getExternalContentSources(): ReadonlySet<string> {
		return this.externalContentSources;
	}

	/**
	 * Replaces the 2026-08 receipt-grounded gate, which pattern-matched the final
	 * prose for completion claims ("marking X done") and unresolved-choice
	 * questions, then spent one or two more full model passes on a match. The
	 * signal is now structured: the schema selector (Jev) judged the message to
	 * need a write, and the turn ended in prose with no mutation and no
	 * disposition. The answer is kept as written and gets a factual receipt
	 * under it; no extra model pass runs. Grounding is upstream: the acting
	 * prompt says a change only happens through a tool call and must never be
	 * described as done without its tool result (ACTOR_COMMISSION_GUIDANCE).
	 */
	takeUnsavedCommissionNotice(value: ClientRequest): string | null {
		if (!dispositionPending(this.phase)) return null;
		// A card under the reply is the change, waiting for the user's click.
		if (this.awaitingUserCard()) return null;
		if (!value.commissionedWriteToolNames?.length) return null;
		return NO_CHANGES_SAVED_NOTICE;
	}

	getRequestExpectation(): TurnContract | null {
		return this.requestExpectation;
	}

	takeRequestCompletionContinuation(value: ClientRequest): ClientRequest | null {
		if (this.awaitingUserCard()) return null;
		const expectation = this.requestExpectation;
		if (
			!this.reviewedBatchExecuted ||
			!expectation ||
			this.requestCompletionContinuationUsed ||
			this.phase !== 'mutating' ||
			value.toolChoice !== 'auto'
		)
			return null;
		const remaining = this.unfinishedContractOutcomeDescriptions();
		if (!remaining.length) return null;
		const ledger = buildWriteLedger(this.turnToolExecutions);
		// An uncertain/failed write must not become a blind retry.
		if (ledger.some((entry) => entry.status !== 'success')) return null;
		this.requestCompletionContinuationUsed = true;
		return appendSystemInstruction(
			{
				...value,
				logicalProviderRound: value.logicalProviderRound + 1,
				providerAttempt: undefined,
				passRole: 'repair',
				repairReason: { kind: 'unfinished_request' },
				toolChoice: 'auto'
			},
			[
				'The proposed final answer was withheld: the original request still has unfulfilled outcomes.',
				`Frozen completion checklist (not write permission): ${JSON.stringify(serializeTurnContractForDeclaration(expectation))}`,
				`Cleanup status (saved and verified no-ops are different): ${JSON.stringify(buildCleanupManifest({ contract: expectation, toolExecutions: this.turnToolExecutions }))}`,
				`Still unfulfilled: ${JSON.stringify(remaining)}.`,
				'Use the successful execution receipts and returned IDs already in the conversation. Complete only missing work; never repeat saved creates or retry uncertain writes. Any new mutation must pass the normal independent batch review. Do not change the checklist to match what happened.',
				'Answer any substantive question even if you cannot confirm a save. If you cannot complete the missing work safely, say what remains undone. Do not claim the entire request is complete.'
			].join('\n')
		);
	}

	getRequestCompletionFallback(answer?: string): string | null {
		if (this.awaitingUserCard()) return null;
		if (!this.reviewedBatchExecuted) return null;
		const expectation = this.requestExpectation;
		const remaining = this.unfinishedContractOutcomeDescriptions();
		if (expectation && remaining.length === 0) return null;
		// A mixed research/edit request still owes the research answer. Only
		// release completed prose-only passes, never a tool lead-in or a
		// receipt-only completion claim. Older reviews may omit receipt_only.
		const candidate = answer?.trim();
		const includeAnswer =
			candidate &&
			!this.reviewedReceiptOnly &&
			(this.reviewedAnswerRequired ||
				this.turnToolExecutions.some(
					({ toolCall, result }) =>
						result.success &&
						!isControlToolName(toolCall.function.name) &&
						!reviewedAgenticChatMutationSpecV1(toolCall.function.name)
				));
		// Leave the one detailed pending disclosure to terminal-text-integrity
		// only when it has the same durable checklist and confirmed writes.
		const confirmed =
			includeAnswer &&
			remaining.length &&
			extractReviewedRequestExpectation(this.turnToolExecutions)
				? renderConfirmedChanges(buildWriteLedger(this.turnToolExecutions), this.writeHomes)
				: null;
		const introduction = expectation
			? 'Some requested work is still unfinished. These changes were saved:'
			: 'I can confirm the saved changes below, but could not verify that the entire request is complete:';
		const summary =
			confirmed ??
			this.renderWriteReceiptFallback(introduction) ??
			`No saved changes are confirmed. ${remaining.length ? `Still pending: ${remaining.join('; ')}.` : 'The entire request could not be verified.'}`;
		return [includeAnswer ? candidate : null, summary, ...this.childCreateFailures]
			.filter(Boolean)
			.join('\n\n');
	}

	validateApprovedMutations(calls: readonly CompletedProviderToolCall[]): ToolValidationIssue[] {
		// Production assembly refuses mutation capabilities without this lane.
		// Keep reviewer-less deterministic/provider fixtures backward-compatible.
		if (!this.semanticReviewRequired) return [];
		// An approved batch is authorized by identity, not by re-deriving
		// permission from a description: these are the same call objects
		// the reviewer read, so the check is that the batch still hashes
		// to what was approved.
		if (this.approvedMutationBatch) {
			return mutationBatchSha256(buildMutationBatch([...calls])) ===
				mutationBatchSha256(this.approvedMutationBatch)
				? []
				: calls.map((call) => ({
						toolCall: completedProviderCallToChatToolCall(call),
						toolName: call.name,
						errors: [
							`Mutation ${call.name} is not part of the independently approved batch. Do not execute it; either finish from the approved calls or propose a new batch for independent review.`
						]
					}));
		}
		if (
			this.executedMutationBatchShas.size === 0 &&
			assessDirectWriteBatch(calls, this.directWriteContext(this.currentRequest)).kind ===
				'simple'
		) {
			return [];
		}
		return rejectUnapprovedMutations(calls);
	}

	/**
	 * Fold one executed tool round into the turn and choose the lane that
	 * streams next. Throws, synchronously, when the round does not bind to the
	 * pending provider round or a reviewer approval does not bind to what it
	 * reviewed.
	 */
	completeToolRound(input: AgenticChatProviderToolRoundInputV1): ToolRoundContinuation {
		if (this.released) {
			throw providerError('provider_invocation_released', 'unknown');
		}
		if (!this.streamed || !this.pendingToolRound || !this.toolRoundCompleted) {
			throw providerError('provider_read_continuation_not_ready', 'unknown');
		}
		if (input.round !== this.nextProviderRound) {
			throw providerError('provider_read_continuation_round_mismatch', 'unknown');
		}
		if (input.results.length !== this.pendingToolRound.calls.length) {
			throw providerError('provider_read_continuation_result_count_invalid', 'unknown');
		}

		const completedToolRound = this.pendingToolRound;
		const roundContainsMutation = completedToolRound.calls.some(
			(call) => call.kind === 'mutation'
		);
		// Only the first eligible write batch may execute directly. Later writes
		// require independent review even when they are individually small.
		const reviewedMutationCompleted =
			roundContainsMutation && this.approvedMutationBatch !== null;
		const directSimpleMutationCompleted =
			!reviewedMutationCompleted &&
			completedToolRound.calls.some(
				(call, index) =>
					call.kind === 'mutation' && isMutationFeedback(input.results[index]!)
			);
		// Some of this round's durable calls persisted and some did not.
		// Nothing here re-runs the failure — a retry of a write whose outcome
		// is unverified is how duplicates are born — so the closing answer
		// has to name both halves.
		const partialMutationBatch =
			completedToolRound.calls.some(
				(call, index) =>
					call.kind === 'mutation' && isMutationFeedback(input.results[index]!)
			) &&
			completedToolRound.calls.some(
				(call, index) =>
					call.kind === 'mutation' && isFailedToolFeedback(input.results[index]!)
			);
		const semanticDispositionToolName = completedToolRound.calls.find((call) =>
			isSemanticDispositionToolName(call.name)
		)?.name;
		const batchReviewApproval = completedToolRound.calls.find(
			(call) => call.name === APPROVE_MUTATION_BATCH_REVIEW_TOOL_NAME
		);
		if (roundContainsMutation) {
			this.clearTurnReadEvidence();
			this.advance({ type: 'tool_round', kind: 'mutation' });
		}
		const roundExecutions = completedToolRound.calls.map((call, index) => {
			const feedback = input.results[index]!;
			validateToolFeedback(call, feedback);
			if (call.kind === 'read' && !isMutationFeedback(feedback)) {
				const failed = isFailedToolFeedback(feedback);
				if (
					agenticChatReadIngestsExternalContentV1({
						toolName: call.name,
						succeeded: !failed,
						result: failed ? undefined : feedback.execution.result
					})
				) {
					this.externalContentSources.add(call.name);
				}
				// A page the web-content check flagged: the write review is told.
				if (!failed && agenticChatReadCarriesFlaggedWebContentV1(feedback.execution.result))
					this.externalContentSources.add(AGENTIC_CHAT_FLAGGED_WEB_CONTENT_SOURCE_V1);
			}
			// A write whose result returns web-derived text (enrich_knowledge's research run).
			if (
				call.kind === 'mutation' &&
				isMutationFeedback(feedback) &&
				agenticChatWriteIngestsExternalContentV1({
					toolName: call.name,
					succeeded: true,
					result: feedback.execution.result
				})
			) {
				this.externalContentSources.add(call.name);
			}
			if (
				!roundContainsMutation &&
				call.kind === 'read' &&
				!isMutationFeedback(feedback) &&
				!isFailedToolFeedback(feedback)
			) {
				memoizeCompletedRead(this.turnReadMemo, call, feedback.execution);
			}
			if (
				call.kind === 'read' &&
				!isControlToolName(call.name) &&
				!isMutationFeedback(feedback) &&
				!isFailedToolFeedback(feedback)
			) {
				const refs = collectReadResultEntityRefs(feedback.execution.result);
				for (const ref of refs) {
					const knownKind = this.turnSeenEntityIds.get(ref.id);
					if (knownKind === undefined || knownKind === 'entity') {
						this.turnSeenEntityIds.set(ref.id, ref.kind);
					}
					if (ref.schedule) {
						this.turnTaskSchedules.set(ref.id, {
							...this.turnTaskSchedules.get(ref.id),
							...ref.schedule
						});
					}
				}
				for (const [id, kind] of selectSingleHitEntityIds(refs, call.canonicalArguments)) {
					this.turnResolvedEntityIds.set(id, kind);
				}
			}
			return {
				toolCall: completedProviderCallToChatToolCall(call),
				result: feedbackToChatToolResult(call.id, feedback)
			};
		});
		// A new successful stage earns one more completion reminder; prose alone does not.
		if (buildWriteLedger(roundExecutions).some((entry) => entry.status === 'success')) {
			this.requestCompletionContinuationUsed = false;
		}
		this.turnToolExecutions.push(...roundExecutions);
		this.requestExpectation = extractReviewedRequestExpectation(this.turnToolExecutions);
		this.createReplayGuard.record(roundExecutions);
		if (roundContainsMutation) {
			const writes = completedToolRound.calls.filter((call) => call.kind === 'mutation');
			this.executedMutationBatchShas.add(mutationBatchSha256(buildMutationBatch(writes)));
		}
		if (reviewedMutationCompleted) {
			this.reviewedBatchExecuted = true;
			this.approvedMutationBatch = null;
			this.heldMutationBatch = null;
		}
		const completedToolCalls = roundExecutions.map(({ toolCall }) => toolCall);
		const pattern = buildRoundToolPattern(completedToolCalls);
		if (roundContainsMutation) {
			// A mutation round is progress. The read-loop ladder restarts, as
			// its own contract promises ("reset to 0 on any write round"), so
			// reads that preceded the write cannot force the turn tool-free
			// right after its first write. Control-only rounds (dispositions,
			// reviewer decisions) are neither reads nor writes and leave the
			// counters alone.
			this.readOnlyRoundCount = 0;
		} else if (pattern.readOps.length > 0) {
			this.readOnlyRoundCount += 1;
			this.advance({ type: 'tool_round', kind: 'read' });
		} else {
			this.advance({ type: 'tool_round', kind: 'control' });
		}

		this.currentRequest = buildContinuationRequest(
			this.currentRequest,
			completedToolRound.calls,
			input.results
		);
		const proposalRevision = this.pendingProposalRevision;
		if (
			proposalRevision &&
			completedToolRound.calls.some(
				(call) => call.name === REQUEST_PROPOSAL_REVISION_TOOL_NAME
			)
		) {
			// A rejected batch returns to the acting model with the reason.
			// It proposes new calls; those are withheld and reviewed again.
			const rejected = this.rejectedMutationBatch;
			if (!rejected) throw providerError('provider_rejected_batch_missing', 'permanent');
			this.rejectedMutationBatch = null;
			this.pendingProposalRevision = null;
			this.currentRequest = buildMutationBatchRevisionRequest(
				this.currentRequest,
				this.admittedTools,
				proposalRevision,
				rejected
			);
			this.pendingToolRound = null;
			this.toolRoundCompleted = false;
			this.nextProviderRound += 1;
			if (this.batchRevisionCount > MAX_REVISIONS_PER_TURN) {
				return {
					lane: 'review_exhaustion',
					usage: completedToolRound.usage,
					heldToolNames: rejected.calls.map((call) => call.name),
					reason: proposalRevision.reason,
					findings: proposalRevision.findings
				};
			}
			return {
				lane: 'acting_pass',
				request: this.currentRequest,
				usage: completedToolRound.usage
			};
		}
		if (batchReviewApproval) {
			const approvalIndex = completedToolRound.calls.indexOf(batchReviewApproval);
			const approvalFeedback = input.results[approvalIndex];
			const approvalResult =
				approvalFeedback &&
				!isFailedToolFeedback(approvalFeedback) &&
				!isMutationFeedback(approvalFeedback)
					? approvalFeedback.execution.result
					: null;
			// Fail closed on any drift between what was reviewed, what was
			// approved, and what is held. The held calls are the only thing
			// that can execute, so an approval that does not bind to them
			// must not become permission to run anything.
			if (
				!this.pendingBatchReviewSha256 ||
				!this.heldMutationBatch ||
				this.heldMutationBatch.sha256 !== this.pendingBatchReviewSha256 ||
				batchReviewApproval.arguments.batch_sha256 !== this.pendingBatchReviewSha256 ||
				approvalResult?.status !== 'mutation_batch_review_approved' ||
				approvalResult.batch_sha256 !== this.pendingBatchReviewSha256
			) {
				throw providerError(
					'provider_mutation_batch_review_identity_mismatch',
					'permanent'
				);
			}
			const approved = this.heldMutationBatch;
			const proposedExpectation = parseRequestExpectation(
				batchReviewApproval.arguments.request_expectation
			);
			const persistedExpectation = parseRequestExpectation(
				approvalResult.request_expectation
			);
			if (
				proposedExpectation &&
				(!persistedExpectation ||
					!requestExpectationsMatch(proposedExpectation, persistedExpectation))
			) {
				throw providerError('provider_request_expectation_identity_mismatch', 'permanent');
			}
			if (proposedExpectation && !this.reviewedBatchExecuted) {
				this.reviewedAnswerRequired =
					batchReviewApproval.arguments.receipt_only === false &&
					approvalResult.receipt_only === false;
				this.reviewedReceiptOnly =
					batchReviewApproval.arguments.receipt_only === true &&
					approvalResult.receipt_only === true;
			}
			this.pendingBatchReviewSha256 = null;
			this.approvedMutationBatch = approved.batch;
			this.advance({ type: 'review', decision: 'approve_batch' });
			this.pendingToolRound = null;
			this.toolRoundCompleted = false;
			this.nextProviderRound += 1;
			// No acting pass between approval and execution: the reviewed
			// calls run exactly as reviewed, so the executed arguments are the
			// approved arguments by construction (F08).
			return {
				lane: 'approved_batch_execution',
				request: this.currentRequest,
				calls: approved.calls,
				usage: completedToolRound.usage
			};
		}
		if (semanticDispositionToolName) {
			this.currentRequest = buildPostSemanticDispositionRequest(
				this.currentRequest,
				this.admittedTools,
				semanticDispositionToolName
			);
		}
		if (
			!semanticDispositionToolName &&
			!roundContainsMutation &&
			dispositionPending(this.phase) &&
			roundExecutions.some(isPendingProposalCardExecution)
		) {
			// A proposal card is the turn's disposition (tasker 122): the user's
			// click makes the change, so this turn may not write it or anything
			// else. Same surface as a read-only declaration; a write asked for
			// after the card in the same turn is refused.
			this.advance({ type: 'disposition', decision: 'read_only' });
			this.currentRequest = buildPostSemanticDispositionRequest(
				this.currentRequest,
				this.admittedTools,
				DECLARE_READ_ONLY_TURN_TOOL_NAME
			);
		}
		const ledgerObservation = this.contextGatheringLedger.observeToolRound({
			roundExecutions,
			roundPattern: pattern,
			toolRounds: this.readOnlyRoundCount,
			// The pass ceiling ends every turn first, so count against whichever
			// budget is smaller; the configured CHAT_MAX_TOOL_ROUNDS (16) is only
			// the executor's backstop.
			maxToolRounds: Math.min(this.maxProviderRounds, MAX_PROVIDER_PASSES_PER_TURN),
			modelPayloadChars: latestToolPayloadChars(this.currentRequest),
			liveContextUsage:
				!pattern.hasWriteOps &&
				(pattern.readOps.length > 0 || pattern.researchOps.length > 0)
					? projectedContextUsage(
							this.currentRequest,
							this.orchestrationTokenBudget,
							this.measuredActingPrompt
						)
					: undefined
		});
		// The ledger is the one read-saturation ladder: novelty, the
		// read-round count floor and the round budget produce at most one
		// system message per round, and its status never steps down
		// between write rounds.
		if (ledgerObservation.message) {
			this.currentRequest = appendSystemInstruction(
				this.currentRequest,
				ledgerObservation.message
			);
		}
		const directWriteNeedsClosingAnswer =
			directSimpleMutationCompleted &&
			roundExecutions.some(doesToolExecutionRequireUserAction);
		this.childCreateFailures = completedToolRound.calls.flatMap((call, index) => {
			const feedback = input.results[index]!;
			if (!CROSS_PROJECT_CREATE_TOOLS.has(call.name) || !isFailedToolFeedback(feedback))
				return [];
			const child = this.baseRequest.projectChildren?.find(
				(child) => child.id === call.arguments.project_id
			);
			if (!child) return [];
			return [
				`The create in ${cleanReceiptText(child.name)} failed. ${cleanReceiptText(feedback.failure.error)}`
			];
		});
		const forceNoToolSynthesis =
			this.childCreateFailures.length > 0 ||
			directWriteNeedsClosingAnswer ||
			partialMutationBatch ||
			ledgerObservation.forceSynthesis;
		const clarificationRequiresToolFreeSynthesis =
			semanticDispositionToolName === REQUEST_TURN_CLARIFICATION_TOOL_NAME;
		// The clarification the executor accepted is the thing the user has
		// to see. Carry its structured question into the synthesis pass so a
		// prose answer that drops the question cannot silently replace it
		// with a promise to act (2026-09-03 document-edit battery).
		const clarificationRender = clarificationRequiresToolFreeSynthesis
			? readClarificationRender(
					completedToolRound.calls.find(
						(call) => call.name === REQUEST_TURN_CLARIFICATION_TOOL_NAME
					)?.arguments ?? {}
				)
			: null;
		if (forceNoToolSynthesis) {
			this.currentRequest = forceToolFreeRequest(this.currentRequest);
			// A batch that only half landed ends here: the failed call is
			// never re-proposed, so the closing answer is bound to the exact
			// receipts rather than to the batch the model intended. Same
			// receipt-grounded synthesis instruction the pass ceiling uses.
			if (partialMutationBatch) {
				this.currentRequest = appendSystemInstruction(
					this.currentRequest,
					buildPartialMutationBatchSynthesisInstruction(
						buildWriteLedger(this.turnToolExecutions)
					)
				);
			} else if (this.providerPassBudgetExhausted()) {
				// The read ladder and the pass ceiling can now run out on the same
				// round (reviews no longer use up passes). The ceiling's instruction is
				// the one that binds the answer to what was actually saved, so it wins.
				this.currentRequest = appendSystemInstruction(
					this.currentRequest,
					this.buildProviderPassBudgetInstruction()
				);
			}
		} else if (directSimpleMutationCompleted) {
			if (!this.semanticReviewRequired) {
				// A reviewer-less host may read evidence for the answer. Fencing the
				// phase also prevents a surface repair from restoring write tools.
				this.advance({ type: 'disposition', decision: 'read_only' });
				this.currentRequest = buildPostSemanticDispositionRequest(
					this.currentRequest,
					this.currentRequest.tools,
					DECLARE_READ_ONLY_TURN_TOOL_NAME
				);
			}
			this.currentRequest = appendSystemInstruction(
				this.currentRequest,
				[
					'The tool results show what was saved. Check the original request and answer remaining questions. Use the returned IDs for requested dependent work.',
					this.semanticReviewRequired
						? 'Propose only outstanding changes. Additional writes require independent review.'
						: 'Only reads are available now. Identify any outstanding changes that were not made.',
					'If only a confirmation is due, give a brief receipt from the results.'
				].join(' ')
			);
		}

		this.pendingToolRound = null;
		this.toolRoundCompleted = false;
		this.nextProviderRound += 1;
		// Approval controls are not unreported reads. A reviewed batch can end
		// immediately once the frozen whole-request checklist and receipts agree.
		const writeReceipt =
			reviewedMutationCompleted &&
			!partialMutationBatch &&
			!clarificationRequiresToolFreeSynthesis
				? this.reviewedWriteReceiptText(completedToolRound.calls)
				: null;
		if (writeReceipt && this.turnCreatedBuildRequestProject()) {
			// The user asked BuildOS to build the thing itself (2026-11-29: a new
			// signup pasted a Linux-distribution spec). "Done — created project"
			// reads as "it's built", so the model writes the closing reply. The
			// work is complete by the same checks as the receipt, so the pass is
			// tool-free: it cannot re-propose the project or add unreviewed writes.
			this.currentRequest = appendSystemInstruction(
				forceToolFreeRequest(this.currentRequest),
				buildBuildRequestClosingInstruction(buildWriteLedger(this.turnToolExecutions))
			);
			this.advance({ type: 'budget', limit: 'force_synthesis' });
			return {
				lane: 'forced_synthesis',
				request: this.currentRequest,
				usage: completedToolRound.usage,
				clarification: null
			};
		}
		if (writeReceipt && this.reviewedReceiptOnly) {
			this.advance({ type: 'budget', limit: 'force_synthesis' });
			return {
				lane: 'reviewed_write_receipt',
				text: writeReceipt,
				usage: completedToolRound.usage
			};
		}
		if (clarificationRequiresToolFreeSynthesis || forceNoToolSynthesis) {
			if (!clarificationRequiresToolFreeSynthesis) {
				this.advance({ type: 'budget', limit: 'force_synthesis' });
			}
			return {
				lane: 'forced_synthesis',
				request: this.currentRequest,
				usage: completedToolRound.usage,
				clarification: clarificationRender
			};
		}
		return {
			lane: 'acting_pass',
			request: this.currentRequest,
			usage: completedToolRound.usage
		};
	}

	nextFollowUpRound(): number {
		return this.highestProviderRound + 1;
	}

	projectFollowUpForReply(): {
		progress: ProjectFollowUp;
		createdFacts?: Record<string, string>;
	} | null {
		const created = this.turnToolExecutions.filter(
			(execution) => execution.toolCall.function.name === 'create_onto_project'
		);
		let interview = this.baseRequest.projectFollowUp ?? null;
		let createdFacts: Record<string, string> | undefined;
		if (created.length) {
			const [project] = buildWriteLedger(created);
			if (created.length !== 1 || project?.status !== 'success' || !project.entityId)
				return null;
			interview = { projectId: project.entityId, questions: [], settledTopics: [] };
			createdFacts = { ...project.changedValues, id: project.entityId };
		}
		if (!interview || this.awaitingUserCard() || this.getRequestCompletionFallback())
			return null;
		const { projectId } = interview;
		for (const execution of this.turnToolExecutions) {
			if (
				!execution.result.success ||
				doesToolExecutionRequireUserAction(execution) ||
				execution.toolCall.function.name === REQUEST_TURN_CLARIFICATION_TOOL_NAME
			)
				return null;
			const shift = extractContextShiftPayload(execution.result);
			if (shift && (shift.new_context !== 'project' || shift.entity_id !== projectId))
				return null;
		}
		return { progress: interview, createdFacts };
	}

	/** The model marked a project it created this turn as a build request (a tool argument). */
	private turnCreatedBuildRequestProject(): boolean {
		return this.turnToolExecutions.some(
			({ toolCall, result }) =>
				result.success &&
				toolCall.function.name === 'create_onto_project' &&
				isBuildRequestProjectCreateArgs(toolCall.function.arguments)
		);
	}

	/**
	 * Render a verified receipt when all reviewed durable outcomes are complete.
	 * The reviewer's receipt-only disposition separately decides whether it can
	 * serve as the whole response.
	 */
	private reviewedWriteReceiptText(calls: readonly NormalizedProviderToolCall[]): string | null {
		if (this.withheldNonMutationCalls) return null;
		// The model saw the user's images this turn and may owe a description.
		if (this.baseRequest.liveVisionRequest) return null;
		if (calls.some((call) => call.kind !== 'mutation')) return null;
		// A result that asks the user something reaches them through the model.
		if (
			this.turnToolExecutions.some((execution) =>
				doesToolExecutionRequireUserAction(execution)
			)
		) {
			return null;
		}
		const ledger = buildWriteLedger(this.turnToolExecutions);
		if (!this.requestExpectation) return null;
		// A rewrite or a draft is answered by its text, not by "content updated".
		if (savedAssistantWrittenDocumentText(this.turnToolExecutions)) return null;
		// Conservatively keep synthesis after ANY domain read; the write
		// checklist cannot prove a requested prose answer was delivered.
		if (
			this.turnToolExecutions.some(
				({ toolCall, result }) =>
					!result.success ||
					(!isControlToolName(toolCall.function.name) &&
						!reviewedAgenticChatMutationSpecV1(toolCall.function.name))
			)
		)
			return null;
		const receipt = buildAgenticChatCompletionReceiptV1({
			contract: null,
			contractSha256: null,
			toolExecutions: this.turnToolExecutions,
			finishedReason: 'stop'
		});
		if (!isAgenticChatRequestFulfilledV1(receipt)) return null;
		const writes = this.turnToolExecutions.filter(({ toolCall }) =>
			reviewedAgenticChatMutationSpecV1(toolCall.function.name)
		);
		// The ledger can credit a count-only outcome from success + proposed
		// fields even when a create returned no saved identity. That is not
		// enough evidence to replace the model's closing pass with "Done".
		if (ledger.length !== writes.length || ledger.some((entry) => !entry.entityId)) return null;
		const alreadySatisfied = receipt.cleanupManifest
			? renderAlreadySatisfiedCleanupItems(receipt.cleanupManifest)
			: null;
		const text = renderDirectWriteReceipt(ledger, this.writeHomes);
		return text ? [text, alreadySatisfied].filter(Boolean).join('\n\n') : null;
	}

	/**
	 * A shared-document confirm card or a proposal card (tasker 122) saved
	 * nothing and ends the turn on the card: the user's click decides, so the
	 * change must not be retried or replaced with an unfinished-work fallback.
	 * Only those structured receipts count. Other `requires_user_action`
	 * results (a calendar reconnect after a saved write, an email or task-move
	 * confirmation, a clarification) leave the rest of the request owed, and
	 * the completion checks still apply.
	 */
	awaitingUserCard(): boolean {
		return this.turnToolExecutions.some(
			(execution) =>
				isPendingSharedDocumentPreview(execution) ||
				isPendingProposalCardExecution(execution)
		);
	}

	// What the turn still owes the user when a budget ends it: the reviewer's
	// request-expectation outcomes no successful write fulfilled.
	private unfinishedContractOutcomeDescriptions(): string[] {
		if (!this.requestExpectation) return [];
		return describePendingCleanupItems(
			buildCleanupManifest({
				contract: this.requestExpectation,
				toolExecutions: this.turnToolExecutions
			}),
			collectEntityTitles(this.turnToolExecutions)
		);
	}

	private directWriteContext(value: ClientRequest): DirectWriteRouteContext {
		return {
			contextType: value.contextType,
			hasSubprojects: Boolean(
				value.projectChildren?.length || value.recentSubprojectIds?.length
			),
			entityId: value.entityId,
			projectId: value.projectId,
			commissionedWriteToolNames: value.commissionedWriteToolNames,
			userMessage:
				typeof this.currentUserMessage === 'string' ? this.currentUserMessage : null,
			resolvedEntityIds: this.turnResolvedEntityIds,
			turnSeenEntityIds: this.turnSeenEntityIds,
			attachedAssetIds: this.attachedAssetIds,
			externalContentSources: this.externalContentSources,
			...(value.focusedTableId
				? { focusedEntityIds: new Set([normalizeId(value.focusedTableId)]) }
				: {}),
			...(value.workspaceProjectId ? { workspaceProjectId: value.workspaceProjectId } : {})
		};
	}
}

/** Structured receipt fields only; the adapter returns the card receipt as the result. */
function isPendingSharedDocumentPreview(execution: FastToolExecution): boolean {
	return (
		execution.result.success === true &&
		execution.toolCall.function?.name === 'update_onto_document' &&
		isSharedDocumentEditCard(execution.result.result)
	);
}
