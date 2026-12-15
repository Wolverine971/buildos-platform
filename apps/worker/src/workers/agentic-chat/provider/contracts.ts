// apps/worker/src/workers/agentic-chat/provider/contracts.ts

import type {
	AgentStreamEventPhaseV1,
	AgenticChatRecoveryFailureClassV1,
	JsonObject
} from '@buildos/shared-types';
import type { ProjectFollowUp } from '@buildos/agentic-chat-runtime/context';
import type { ContextFinderRecordRef } from '@buildos/agentic-chat-runtime/context-finder';
import type { AgenticChatWorkerExecutionInputV1 } from '../turn/execution-input';
import type { AgenticChatLiveVisionResolveInputV1 } from '../tools/live-vision';
import type { AgenticChatReadToolExecutionV1 } from '../tools/tool-execution';

export type AgenticChatProviderUsageV1 = {
	promptTokens: number;
	completionTokens: number;
	totalTokens: number;
};

export type AgenticChatTurnProviderContentPartV1 =
	| { type: 'text'; text: string }
	| {
			type: 'image_url';
			image_url: { url: string; detail: 'auto' | 'low' | 'high' };
	  };

export type AgenticChatTurnProviderMessageV1 = {
	role: 'system' | 'user' | 'assistant' | 'tool';
	content: string | AgenticChatTurnProviderContentPartV1[];
	tool_calls?: JsonObject[];
	tool_call_id?: string;
};

export type AgenticChatTurnProviderToolV1 = {
	type: 'function';
	function: {
		name: string;
		description: string;
		parameters: JsonObject;
	};
};

export type AgenticChatOutputBudgetSignal = {
	kind: 'pressure' | 'exhausted';
	limit: number;
	completionTokens: number | null;
	reasoningTokens: number | null;
};

export type AgenticChatTurnProviderClientEventV1 =
	| { type: 'text'; content: string }
	/** Harness-owned progress emitted between discarded and recovery attempts. */
	| { type: 'output_budget_recovery'; providerAttempt: number }
	| {
			type: 'done';
			finishedReason?: string;
			outputBudget?: AgenticChatOutputBudgetSignal;
			usage?: {
				promptTokens?: number;
				completionTokens?: number;
				totalTokens?: number;
				prompt_tokens?: number;
				completion_tokens?: number;
				total_tokens?: number;
			};
	  }
	| { type: 'tool_call'; toolCall: unknown }
	| {
			type: 'error';
			error: string;
			retryable: boolean;
			/**
			 * Why a retryable error was raised when the reason is not provider
			 * pressure. A truncated tool call (arguments cut off, or a finish reason
			 * that contradicts the streamed calls) is retried on another route but
			 * must not degrade the turn's capacity window the way a 429 does.
			 * `output_budget_exhausted` discards the pass and permits one bounded
			 * reasoning-off recovery, without blaming the endpoint.
			 * `dispatch_denied` means a dispatch gate refused the physical request
			 * before any network I/O; it is never produced without a gate.
			 */
			cause?:
				| 'tool_arguments_truncated'
				| 'slow_stream'
				| 'dispatch_denied'
				| 'output_budget_exhausted';
			outputBudget?: AgenticChatOutputBudgetSignal;
	  };

/** One physical HTTP request the client is about to send (Tasker 87 dispatch hook). */
export type AgenticChatProviderDispatchRequestV1 = {
	routeId: string;
	routeKind: 'openrouter' | 'openai_compatible';
	/** Model this request names, after per-turn route health. */
	model: string;
	/** Provider-internal fallbacks carried inside the same HTTP request. */
	fallbackModels: readonly string[];
	/** Exact UTF-8 bytes of the serialized request body. */
	serializedRequestBytes: number;
	/** The `max_tokens` value actually sent. */
	maxOutputTokens: number;
};

export type AgenticChatProviderDispatchUsageV1 = {
	promptTokens: number;
	completionTokens: number;
	totalTokens: number;
	reasoningTokens: number | null;
	cachedPromptTokens: number | null;
	/** Provider-reported USD cost, when the provider reported one. */
	costUsd: number | null;
	modelUsed: string | null;
};

/**
 * What the client can prove about one physical request after it ended.
 * `provider_error_response`: a non-2xx HTTP response before any stream.
 * `stream_ended`: a response stream was accepted and has closed (any status).
 * `no_provider_receipt`: the request may have crossed the provider boundary
 * without a response (timeout, network failure, abort before headers).
 */
export type AgenticChatProviderDispatchReceiptV1 = {
	kind: 'provider_error_response' | 'stream_ended' | 'no_provider_receipt';
	httpStatus: number | null;
	requestId: string | null;
	usage: AgenticChatProviderDispatchUsageV1 | null;
};

export type AgenticChatProviderDispatchPermitV1 = {
	/** Records the physical outcome exactly once. Never throws; settlement is asynchronous. */
	settle(receipt: AgenticChatProviderDispatchReceiptV1): void;
};

/**
 * Admission for each physical provider request. The client calls `admit` after it
 * serializes a request and before any network I/O; a rejection means no request is sent.
 */
export type AgenticChatProviderDispatchGateV1 = {
	/** OpenRouter `provider.max_price`, in USD per million tokens and USD per request. */
	readonly providerMaxPrice: { prompt: number; completion: number; request: number };
	admit(
		request: AgenticChatProviderDispatchRequestV1,
		signal: AbortSignal
	): Promise<AgenticChatProviderDispatchPermitV1>;
};

/** A dispatch gate refused a physical request; nothing was sent. */
export class AgenticChatProviderDispatchDeniedError extends Error {
	constructor(
		readonly code: string,
		message: string
	) {
		super(message);
		this.name = 'AgenticChatProviderDispatchDeniedError';
	}
}

/**
 * Remaining wall-clock budget for the whole turn, set by the executor. Each
 * network attempt derives its own timeout from it so that one slow pass cannot
 * consume the entire budget and leave later passes to die at the wall.
 */
export type AgenticChatProviderBudgetV1 = {
	deadlineAtMs: number;
};

export type AgenticChatProviderPassRoleV1 =
	| 'acting'
	| 'contract_review'
	| 'mutation_review'
	| 'research_review'
	| 'repair'
	| 'final_response';

/** Content-free host telemetry; never part of the model request body. */
export type AgenticChatWriteRouteV1 = {
	reason:
		| Extract<
				import('./write-routing').DirectWriteBatchAssessment,
				{ kind: 'contract_required' }
		  >['reason']
		| 'reviewed_turn_continuation';
	tools: string[];
	count: number;
	batchSha256?: string;
};

/**
 * Content-free host telemetry: why a `repair` pass was needed. Every repair is a
 * full extra model pass, and without this the usage log could not say whether
 * the cause was a tool missing from the surface, bad arguments, or something
 * else. Fixed codes and tool names only; never part of the model request body.
 */
export type AgenticChatRepairReasonV1 = {
	kind:
		| 'empty_reply'
		| 'reviewer_control_called'
		| 'tool_not_on_surface'
		| 'invalid_arguments'
		| 'repeated_saved_proposal'
		| 'unfinished_request'
		| 'reviewer_revision';
	/** The tools the rejected calls named, when the repair is about specific calls. */
	tools?: string[];
};

export type AgenticChatRecordIndexV1 = {
	kind:
		| 'finder_record_index'
		| 'user_focused_knowledge_entry'
		| 'user_selected_knowledge_entries';
	messageIndex: number;
	records: readonly ContextFinderRecordRef[];
};

export type AgenticChatTurnProviderClientRequestV1 = {
	writeRoute?: AgenticChatWriteRouteV1;
	repairReason?: AgenticChatRepairReasonV1;
	/** Worker-injected context blocks have separate provenance and compact record indexes for review. */
	recordIndexes?: readonly AgenticChatRecordIndexV1[];
	/** Host-only identities observed in admitted context, finder output and successful tool results. */
	loadedEntityIds?: readonly string[];
	messages: readonly AgenticChatTurnProviderMessageV1[];
	tools: readonly AgenticChatTurnProviderToolV1[];
	toolChoice: 'none' | 'auto' | 'required';
	userId: string;
	sessionId: string;
	turnRunId: string;
	streamRunId: string;
	clientTurnId: string;
	contextType: string;
	entityId: string | null;
	projectId: string | null;
	queueJobId: string;
	processingToken: string;
	executionGeneration: number;
	providerRound: 'initial' | 'synthesis';
	logicalProviderRound: number;
	/** Optional per-pass ceiling; the client also enforces its configured maximum. */
	maxOutputTokens?: number;
	/** Private structured decision. Its raw output must never enter the live text preview. */
	responseFormat?: 'json_object';
	/**
	 * Explicit reasoning budget. `low` for bounded workflow passes; `none` turns
	 * thinking off (the only control DeepSeek V4.1 Flash honors on OpenRouter —
	 * it ignores `effort`). Ordinary calls keep their policy.
	 */
	reasoningEffort?: 'low' | 'none';
	/** The one buffered retry for exhausted actor output; not a transport retry. */
	outputBudgetRecovery?: boolean;
	passRole?: AgenticChatProviderPassRoleV1;
	providerAttempt?: number;
	/** Only the atomic pass buffer may opt in, while its single retry remains. */
	allowSlowStreamRecovery?: boolean;
	/**
	 * The atomic buffer can still claim its reasoning-off recovery, so a watched
	 * pass may be cut off as runaway reasoning instead of running to the cap.
	 */
	allowRunawayReasoningCutoff?: boolean;
	/** The atomic buffer's last existing attempt; no further retry will follow. */
	finalBufferedAttempt?: boolean;
	/**
	 * The atomic buffer can start a backup request while this one still runs.
	 * A client that watches stream progress calls this at most once, when the
	 * stream looks stalled, without ending it. Clients may ignore it.
	 */
	slowStreamHedge?: (signal: AgenticChatSlowStreamHedgeSignalV1) => void;
	/**
	 * Set on a backup request: the endpoint it must avoid (the stalled one) and why
	 * it started. Applies to this request only; the turn's routing memory marks the
	 * stalled endpoint failed only if its request then loses.
	 */
	hedge?: {
		avoidProviderSlugs: readonly string[];
		trigger: AgenticChatSlowStreamHedgeSignalV1;
	};
	/**
	 * Read at every check. False once this attempt is the pass's last chance (its
	 * backup already failed): it must not be abandoned as slow or cut off as
	 * runaway reasoning, because no retry would follow.
	 */
	mayAbandon?: () => boolean;
	/** Parent for receipt writes when `signal` ends with this attempt alone (hedging). */
	observationSignal?: AbortSignal;
	/** Turn-level deadline; absent for fixtures and legacy callers. */
	budget?: AgenticChatProviderBudgetV1;
	/** Durable per-request reservation (workflow v1 only). Absent on the ordinary path. */
	dispatchGate?: AgenticChatProviderDispatchGateV1;
	/** Host-authorized document specialist surface; requires durable dispatch metering. */
	workflowToolPolicy?: 'bounded_document_read_v1';
	signal: AbortSignal;
};

/** Why a watched stream asked for a backup request. */
export type AgenticChatSlowStreamHedgeSignalV1 = {
	reason: 'slow_stream' | 'no_first_progress';
	/** The window judged: recent generation for `slow_stream`, time since open otherwise. */
	elapsedMs: number;
	outputBytes: number;
	/** The endpoint serving the stalled stream, when the response named it. */
	providerSlug: string | null;
};

export type AgenticChatTurnProviderClientPortV1 = {
	stream(
		input: AgenticChatTurnProviderClientRequestV1
	): AsyncIterable<AgenticChatTurnProviderClientEventV1>;
	/** Avoid the completed response's route on the next already-budgeted repair. Does not retry. */
	rejectRepeatedInvalidToolResponse?(input: AgenticChatTurnProviderClientRequestV1): void;
	/**
	 * Display-only live answer preview for this client's user-facing passes. Only
	 * the acting client carries it; reviewer clients never do, so their passes stay
	 * fully buffered.
	 */
	livePreview?: AgenticChatLiveTextPreviewPortV1;
};

/**
 * One display-only preview update for a streaming pass. Never durable: the
 * buffered pass still decides what reaches the executor, and durable events
 * supersede the preview on the client.
 */
export type AgenticChatLiveTextPreviewUpdateV1 = {
	turnRunId: string;
	executionGeneration: number;
	/** Unique per physical pass attempt; a retry gets a new key. */
	passKey: string;
	/** Cumulative visible text of this attempt so far (capped); empty on discard. */
	text: string;
	state: 'streaming' | 'discard';
};

export type AgenticChatLiveTextPreviewPortV1 = {
	/** Fire-and-forget. Must never throw, block, or change the turn. */
	publish(update: AgenticChatLiveTextPreviewUpdateV1): void;
};

/** Internal request state shared by the provider coordinator and extracted helpers. */
export type AgenticChatTurnProviderRequestV1 = AgenticChatTurnProviderClientRequestV1 & {
	projectFollowUp?: ProjectFollowUp;
	/** The final project reply is assembled before any of its draft text is shown. */
	withholdProjectDraft?: boolean;
	liveVisionRequest?: Omit<AgenticChatLiveVisionResolveInputV1, 'signal'>;
	/**
	 * Mounted tools the schema selector must keep, chosen from structured turn
	 * facts (e.g. project images attached to this message), never message text.
	 */
	toolSelectionPins?: readonly string[];
	/**
	 * The table document the chat is focused on (BuildOS Tables, 2026-10-04),
	 * from the admitted context's structured focus entity and its type_key, never
	 * from message text. Pins the table tools and resolves the table as the
	 * focused entity for direct row writes.
	 */
	focusedTableId?: string;
	/**
	 * The user's own Workspace project id, from the admitted context the server
	 * loaded (`data.workspace_project_id`), never from message text. A new task or
	 * document there routes directly, like one in the focused project.
	 */
	workspaceProjectId?: string;
	/**
	 * What a calendar or daily brief chat was opened on (an event's project and task, the
	 * brief's projects), from the admitted context the server loaded, never from message text.
	 * It points the context finder; it grants no access (chat-door-anchors.ts).
	 */
	doorAnchors?: import('./chat-door-anchors').ChatDoorAnchors;
	/** Server-loaded direct children of the admitted project, including read-only ones. */
	recentSubprojectIds?: readonly string[];
	projectChildren?: readonly import('@buildos/shared-types').ProjectFamilyChildV1[];
	/**
	 * Mutation tools the schema selector (Jev) scored at or above
	 * JEV_WRITE_COMMISSION_THRESHOLD for the current message: a structured,
	 * model-judged signal that the message asks for a durable change. Set only
	 * from selector probabilities, never from message text; absent when the
	 * selector did not classify (shadow, off, fallback, ineligible pass).
	 */
	commissionedWriteToolNames?: readonly string[];
	/**
	 * The selector's structured verdict for the current message (Jev `on` mode
	 * only; absent in shadow/off). `writeCommission` is the
	 * current_turn_write_commission probability when Jev classified, else null.
	 * Read by the write-commission shadow log and the turn-rules playbook pick.
	 */
	toolSelectionOutcome?: {
		status: 'selected' | 'fallback' | 'skipped';
		writeCommission: number | null;
		/** AGENTIC_CHAT_HOLD_UNCOMMISSIONED_WRITES was on for this selection. */
		holdEnabled: boolean;
	};
	/**
	 * AGENTIC_CHAT_HOLD_UNCOMMISSIONED_WRITES: mutation schemas withheld from
	 * this turn because Jev scored the message as not commissioning a change.
	 * The turn state keeps them off every later surface.
	 */
	heldWriteToolNames?: readonly string[];
	unavailableSkillRepairAttempted?: boolean;
	/** One bounded re-ask after a completion that carried neither text nor tool calls. */
	emptyReplyRepairAttempted?: boolean;
};

/**
 * Which decision-maker authored a control-tool call. Reviewer lanes and harness
 * fallbacks are distinct models/paths from the acting model; recording the
 * author on the durable row is what lets a later investigation attribute a
 * clarification or approval without joining provider usage logs by timestamp.
 */
export type AgenticChatControlDecisionAuthorV1 =
	| 'acting_model'
	| 'contract_reviewer'
	| 'mutation_batch_reviewer'
	| 'harness_review_fallback'
	| 'harness_candidate_gate';

export type AgenticChatProviderToolSchedulingV1 = {
	/** Stable model-authored identity scoped to one provider tool-call response. */
	callRef: string | null;
	/** Same-response call refs that must finish successfully before this call starts. */
	after: readonly string[];
};

type AgenticChatProviderScheduledToolStepV1 = {
	/** Logical model pass that authored this call; preserved through execution telemetry. */
	logicalProviderRound: number;
	/** Worker protocol metadata; never forwarded to a domain adapter. */
	scheduling?: AgenticChatProviderToolSchedulingV1;
};

/**
 * What the context finder added to a turn's opening request, kept beside the turn's prompt
 * snapshot (`chat_prompt_snapshots.prompt_sections.context_injection`) so "what was the model
 * given" can be replayed. The snapshot itself is taken at preparation, before the finder runs.
 * Server-side only: it rides on the `context_selection` step and is never published.
 */
export type AgenticChatContextInjectionRecordV1 = {
	version: 1;
	/** Which finder ran: the project finder, or the workspace finder of a global chat. */
	scope: 'project' | 'global';
	injected: boolean;
	/** The exact string appended to the opening request; null when nothing was injected. */
	text: string | null;
	chars: number;
	/** sha256 hex of `text` (UTF-8); the same value as `context_selection.injection.sha256`. */
	sha256: string | null;
	/** The finder's own outcome, copied from its event: selected, empty or unavailable. */
	status: string | null;
	/** Why nothing was found, for example `deadline`; null on a normal run. */
	failure: string | null;
	/** Where the injection sits in the opening request's messages; null when not injected. */
	messageIndex: number | null;
	/** Reader tools mounted because of the injection. */
	toolPins: string[];
	/** Every tool the opening request offered, after tool selection and pins. */
	openingToolNames: string[];
};

export type AgenticChatProviderStepV1 =
	| { type: 'text_delta'; text: string; hostNotice?: true }
	| {
			type: 'semantic';
			transitionId: string;
			phase: AgentStreamEventPhaseV1;
			eventType: string;
			currentActivity: string;
			eventPayload: JsonObject;
			/** Never published: the executor files it on the turn's prompt snapshot. */
			contextInjection?: AgenticChatContextInjectionRecordV1;
	  }
	| (AgenticChatProviderScheduledToolStepV1 & {
			type: 'read_tool';
			callTransitionId: string;
			resultTransitionId: string;
			providerToolCallId: string;
			toolName: string;
			arguments: JsonObject;
			/** Present on control-tool calls; absent on ordinary reads. */
			decidedBy?: AgenticChatControlDecisionAuthorV1;
	  } & (
				| {
						/**
						 * A provider call rejected before execution. The executor records the
						 * failed call behind the same durable/public fence as a normal read, but
						 * never invokes the read adapter or returns it through the round bridge.
						 */
						validationFailure: {
							error: string;
							toolCategory: string | null;
						};
						memoServed?: never;
				  }
				| {
						/**
						 * An exact successful pure read already completed in this turn. The
						 * executor skips the read adapter but still persists and publishes this
						 * call-specific execution before returning it to the provider.
						 */
						memoServed: AgenticChatReadToolExecutionV1;
						validationFailure?: never;
				  }
				| { validationFailure?: never; memoServed?: never }
			))
	| (AgenticChatProviderScheduledToolStepV1 & {
			type: 'mutating_tool';
			callTransitionId: string;
			resultTransitionId: string;
			logicalOperationId: string;
			providerToolCallId: string;
			toolName: string;
			operationName: string;
			arguments: JsonObject;
			downstreamIdempotencySupported: boolean;
			/**
			 * The user's words this change came from (`from_quote`, tasker 155). Display only:
			 * published with the call so the chat can light the phrase up; never reaches review,
			 * the adapter or effect identity.
			 */
			sourceQuote?: string;
	  })
	| {
			type: 'finish';
			finishedReason: string;
			projectFollowUp?: ProjectFollowUp;
			usage: AgenticChatProviderUsageV1 | null;
	  };

export type AgenticChatProviderInputV1 = {
	executionInput: AgenticChatWorkerExecutionInputV1;
	/** Current queue ownership token used only for fenced private observations. */
	processingToken: string;
	/**
	 * Turn wall-clock deadline. Threaded into every acting and reviewer pass so
	 * each network attempt's timeout is bounded by the time actually left.
	 */
	budget?: AgenticChatProviderBudgetV1;
	signal: AbortSignal;
};

export const AGENTIC_CHAT_WORKER_PROMPT_SNAPSHOT_VERSION = 'agentic_chat_worker_prompt_v1' as const;

/**
 * Exact durable text/tool prompt captured during preparation, before the start
 * fence permits network I/O. Ephemeral signed media URLs are resolved only
 * after that fence and never enter this snapshot; their immutable identities
 * and validation outcomes use the private execution-observation ledger.
 */
export type AgenticChatPreparedPromptSnapshotV1 = {
	snapshotVersion: typeof AGENTIC_CHAT_WORKER_PROMPT_SNAPSHOT_VERSION;
	modelMessages: JsonObject[];
	toolDefinitions: JsonObject[];
	systemPromptSha256: string;
	messagesSha256: string;
	toolsSha256: string;
	systemPromptChars: number;
	messageChars: number;
	approxPromptTokens: number;
};

export type AgenticChatPreparedProviderInvocationV1 = {
	/** Read-only workflows must also suppress automatic research/future domain capture. */
	automaticDomainCapture?: 'disabled';
	/** Exact immutable prompt sent by this prepared invocation. */
	promptSnapshot?: AgenticChatPreparedPromptSnapshotV1;
	/** No network/provider work may begin until the executor calls this after its start fence. */
	stream(): AsyncIterable<AgenticChatProviderStepV1>;
	/**
	 * Multi-round continuation. A provider round ends when
	 * its iterable completes without emitting `finish`; the executor then calls
	 * this with every successful tool result of that round — each already durable in the
	 * tool-execution ledger and publicly committed as a `tool_result` event —
	 * and consumes the returned round the same way.
	 */
	continueWithToolResults?(
		input: AgenticChatProviderToolRoundInputV1
	): AsyncIterable<AgenticChatProviderStepV1>;
	/** Clear provider-owned pure-read memoization before any write can execute. */
	invalidateReadMemo?(): void;
	/**
	 * The reply's record-link pass, for text the host appends after the provider
	 * finished (the terminal disclosure). Pure and synchronous: this turn's evidence only.
	 */
	groundHostText?(text: string): string;
	/** Idempotently release any pre-start capacity reservation. */
	release(): void;
};

export type AgenticChatProviderReadSynthesisInputV1 = {
	providerToolCallId: string;
	toolName: string;
	arguments: JsonObject;
	execution: AgenticChatReadToolExecutionV1;
};

export type AgenticChatProviderMutationSynthesisInputV1 = {
	providerToolCallId: string;
	toolName: string;
	arguments: JsonObject;
	execution: {
		result: JsonObject | null;
		executionTimeMs: number | null;
		tokensConsumed: number | null;
		affectedEntities: JsonObject[];
		toolCategory: string;
		resultCount: null;
		zeroResult: null;
		requiresUserAction: boolean | null;
	};
	mutation: {
		effectId: string;
		logicalOperationId: string;
		operationName: string;
		replayed: boolean;
	};
};

export type AgenticChatProviderFailedToolSynthesisInputV1 = {
	providerToolCallId: string;
	toolName: string;
	arguments: JsonObject;
	failure: {
		kind: 'known_execution_failure' | 'dependency_failed';
		error: string;
		toolCategory: string | null;
		modelPayload: JsonObject;
	};
};

export type AgenticChatProviderToolSynthesisInputV1 =
	| AgenticChatProviderReadSynthesisInputV1
	| AgenticChatProviderMutationSynthesisInputV1
	| AgenticChatProviderFailedToolSynthesisInputV1;

export type AgenticChatProviderToolRoundInputV1 = {
	/** 1-based provider round about to start; the initial `stream()` pass is round 1. */
	round: number;
	/** Ordered durable/public results from the preceding provider round. */
	results: readonly AgenticChatProviderToolSynthesisInputV1[];
};

/**
 * Production providers use `prepare` to validate input and reserve a slot before
 * the execution-start CAS. The legacy `stream` shape remains only for
 * deterministic fixtures and must not be used by a real provider adapter.
 */
export type AgenticChatProviderPortV1 = {
	prepare?(input: AgenticChatProviderInputV1): Promise<AgenticChatPreparedProviderInvocationV1>;
	stream?(input: AgenticChatProviderInputV1): AsyncIterable<AgenticChatProviderStepV1>;
};

export type ContractReviewRejectionCode =
	| 'ungrounded_reference_id'
	| 'unexpected_control_tool'
	| 'revision_disallowed'
	| 'revision_value_unchanged'
	| 'revision_evidence_invalid'
	/** Soft (first decision only): a batch revision that names no wrong held call. */
	| 'revision_without_defective_call'
	/** Soft (first decision only): batch revision findings the executor would reject. */
	| 'revision_findings_invalid'
	| 'corrected_contract_invalid'
	| 'approval_sha_mismatch'
	| 'decision_schema_invalid'
	| 'unexecutable_effect_fields'
	| 'provider_failure'
	| 'decision_truncated'
	| 'unexpected_finish_reason'
	| 'unreadable_decision'
	| 'missing_done'
	| 'decision_count_invalid';

/** Shape-only review telemetry: no reviewer prose, argument values, or user text. */
export type ContractReviewDiagnostic = Readonly<{
	kind: 'rejected_contract_review';
	code: ContractReviewRejectionCode;
	finished: boolean;
	finishedReason: string | null;
	validationIssueCount: number;
	/** Fixed schema keywords only; validation messages may contain private values. */
	validationIssueFields: string[];
	calls: Array<{
		toolName: string | null;
		argumentBytes: number;
		argumentSha256: string;
		truncated: boolean;
	}>;
}>;

export type AgenticChatProviderExecutionDiagnosticV1 =
	| ContractReviewDiagnostic
	| Readonly<{
			kind: 'rejected_tool_name';
			rejectedToolName: string | null;
			rejectedToolNameLength: number;
			advertisedToolCount: number;
			repeatedAdvertisedToolName: string | null;
			repeatedToolNameCount: number | null;
	  }>
	/**
	 * Why a provider's streamed tool arguments could not be accepted, carrying
	 * only shape and position — never argument content. Added after the
	 * 2026-08-20 battery, where `provider_tool_arguments_invalid` alone could not
	 * distinguish a model emitting malformed JSON from a generation truncated at
	 * its token cap, and the retained evidence named neither.
	 */
	| Readonly<{
			kind: 'rejected_tool_arguments';
			toolName: string | null;
			/**
			 * Which acceptance step rejected the arguments. `finish_reason` means
			 * the calls were streamed but the provider reported a finish reason
			 * other than tool calls, so the arguments cannot be trusted complete.
			 */
			stage: 'delta_type' | 'json_parse' | 'json_shape' | 'finish_reason';
			/** Assembled argument bytes at rejection. */
			argumentBytes: number;
			/** SHA-256 of the assembled arguments, for correlating repeats. */
			argumentSha256: string;
			/** Byte offset JSON.parse reported, when it reported one. */
			parseErrorOffset: number | null;
			/** Coarse parse category; never the offending text. */
			parseErrorCategory:
				| 'unexpected_end'
				| 'unterminated'
				| 'unexpected_token'
				| 'other'
				| null;
			/** The provider's claimed finish reason for this pass, when known. */
			finishedReason: string | null;
			/** True when the pass consumed its entire completion budget. */
			completionBudgetExhausted: boolean;
	  }>;

export class AgenticChatProviderExecutionError extends Error {
	constructor(
		readonly code: string,
		readonly failureClass: AgenticChatRecoveryFailureClassV1,
		message: string,
		readonly diagnostic: AgenticChatProviderExecutionDiagnosticV1 | null = null
	) {
		super(message);
		this.name = 'AgenticChatProviderExecutionError';
	}
}
