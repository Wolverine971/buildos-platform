// apps/worker/src/workers/agentic-chat/provider/provider-pass.ts

import { AGENTIC_CHAT_LIVE_TEXT_PREVIEW_MAX_BYTES } from '@buildos/shared-types';
import type { AgenticChatProviderCapacity } from './provider-capacity';
import type {
	AgenticChatLiveTextPreviewPortV1,
	AgenticChatProviderPassRoleV1,
	AgenticChatSlowStreamHedgeSignalV1,
	AgenticChatTurnProviderClientEventV1,
	AgenticChatTurnProviderClientPortV1,
	AgenticChatTurnProviderRequestV1
} from './contracts';
import { throwIfAborted } from '../shared/abortable-deadline';
import { AgenticChatProviderHedgeLostError } from './openrouter/errors';
import { canonicalFinishedReason, providerError } from './protocol';
import { providerClientRequest } from './request-builders';
import {
	ACTING_OUTPUT_TOKENS,
	OUTPUT_RECOVERY_MIN_REMAINING_MS,
	isActingOutputPass,
	outputBudgetInstruction,
	outputBudgetSignal
} from './output-budget';
import {
	appendToolCallDelta,
	createToolCallAccumulator,
	detectToolCallPassTruncation
} from './stream-tool-calls';

const MAX_RETRYABLE_PROVIDER_PASS_RETRIES = 1;
const MAX_BUFFERED_PROVIDER_PASS_BYTES = 512 * 1024;

/** At most one live-preview broadcast per this interval for one pass (and so one turn). */
export const LIVE_TEXT_PREVIEW_INTERVAL_MS = 100;

/**
 * Passes whose prose can become the user's answer: the acting loop (opening
 * pass, continuations, repairs) and forced synthesis. Reviewer lanes and
 * other internal passes carry their own roles and never preview.
 */
const LIVE_TEXT_PREVIEW_PASS_ROLES: ReadonlySet<AgenticChatProviderPassRoleV1> =
	new Set<AgenticChatProviderPassRoleV1>(['acting', 'repair', 'final_response']);

/**
 * The preview port for this pass, or null. Decided only from structured pass
 * state: the client must carry a port (only the acting client does), the role
 * must be user-facing, and a `required` pass is excluded because it must call
 * a tool — any prose it writes is withheld or re-asked, never the answer.
 */
export function livePreviewPortFor(
	request: AgenticChatTurnProviderRequestV1,
	client: AgenticChatTurnProviderClientPortV1
): AgenticChatLiveTextPreviewPortV1 | null {
	const port = client.livePreview;
	if (!port) return null;
	if (request.toolChoice === 'required' || request.responseFormat || request.withholdProjectDraft)
		return null;
	return LIVE_TEXT_PREVIEW_PASS_ROLES.has(request.passRole ?? 'acting') ? port : null;
}

type ProviderPassEvent = AgenticChatTurnProviderClientEventV1;
type ProviderOutputPolicy = {
	pressure(): void;
	claimRecovery(): boolean;
	/** Whether `claimRecovery` would succeed, without claiming. Absent means yes. */
	canClaimRecovery?(): boolean;
	/** A durable result can ground a prose-only partial from the last attempt. */
	canRecoverSavedWriteAnswer?(): boolean;
};

/** What one physical attempt produced. Nothing reaches the executor from here. */
type ProviderAttemptOutcome =
	| { kind: 'retry'; budgetRecovery: AgenticChatTurnProviderRequestV1 | null }
	| {
			kind: 'terminal';
			buffered: ProviderPassEvent[];
			terminalError: boolean;
			/** Truncated calls on an attempt with no retry left; the consumer names it. */
			truncated: boolean;
	  }
	| { kind: 'incomplete'; toolCall: ProviderPassEvent };

type SettledProviderAttempt =
	| { ok: true; outcome: ProviderAttemptOutcome }
	| { ok: false; error: unknown };

const settleProviderAttempt = (
	attempt: Promise<ProviderAttemptOutcome>
): Promise<SettledProviderAttempt> =>
	attempt.then(
		(outcome) => ({ ok: true as const, outcome }),
		(error: unknown) => ({ ok: false as const, error })
	);

/** A clean, complete pass the executor can take as is. */
const usableProviderAttempt = (settled: SettledProviderAttempt): boolean =>
	settled.ok &&
	settled.outcome.kind === 'terminal' &&
	!settled.outcome.terminalError &&
	!settled.outcome.truncated;

/**
 * How long a finished pass waits for the losing request to record its receipts,
 * so they land before the turn's effects drain. An abort settles in microtasks.
 */
const HEDGE_LOSER_SETTLE_MS = 1_000;

function settleBriefly(work: Promise<unknown>, ms: number): Promise<void> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	return Promise.race([
		work.then(() => undefined),
		new Promise<void>((resolve) => {
			timer = setTimeout(resolve, ms);
			timer.unref?.();
		})
	]).finally(() => clearTimeout(timer));
}

function linkAttemptSignal(parent: AbortSignal): {
	signal: AbortSignal;
	abort(reason: Error): void;
	release(): void;
} {
	const controller = new AbortController();
	const forward = () => controller.abort(parent.reason);
	if (parent.aborted) controller.abort(parent.reason);
	else parent.addEventListener('abort', forward, { once: true });
	return {
		signal: controller.signal,
		abort: (reason) => {
			if (!controller.signal.aborted) controller.abort(reason);
		},
		release: () => parent.removeEventListener('abort', forward)
	};
}

/**
 * Streams one physical attempt into a buffer and decides its outcome. `mayRetry`
 * is asked at the moment of each decision, so an attempt that a backup request
 * has already replaced cannot claim the pass's single retry.
 */
async function consumeProviderAttempt(input: {
	request: AgenticChatTurnProviderRequestV1;
	attemptRequest: AgenticChatTurnProviderRequestV1;
	client: AgenticChatTurnProviderClientPortV1;
	clientInput: Parameters<AgenticChatTurnProviderClientPortV1['stream']>[0];
	preview: LiveTextPreviewEmitter | null;
	capacity: Pick<AgenticChatProviderCapacity, 'markTemporarilyUnavailable'>;
	retryableFailureCooldownMs: number;
	outputPolicy?: ProviderOutputPolicy;
	mayRetry(): boolean;
	/** Called synchronously once the outcome is fixed, before the stream is closed. */
	onDecided?(): void;
}): Promise<ProviderAttemptOutcome> {
	const { request, attemptRequest, preview, outputPolicy } = input;
	const buffered: ProviderPassEvent[] = [];
	let bufferedBytes = 0;
	let outcome: ProviderAttemptOutcome | null = null;
	// Shadow of the consumer's accumulator, used only to recognise a
	// truncated pass before it is released. Protocol violations are left for
	// the consumer to name; they make the pass unobservable here.
	const shadowToolCalls = createToolCallAccumulator();
	let shadowObservable = true;
	try {
		for await (const received of input.client.stream(input.clientInput)) {
			throwIfAborted(request.signal);
			let event = received;
			// Also cover compatible clients/fixtures which return length as done.
			if (event.type === 'done' && isActingOutputPass(request)) {
				const signal =
					event.outputBudget ??
					outputBudgetSignal(
						request.maxOutputTokens ?? ACTING_OUTPUT_TOKENS,
						canonicalFinishedReason(event.finishedReason),
						null
					);
				if (signal?.kind === 'exhausted')
					event = {
						type: 'error',
						error: 'Actor output budget exhausted',
						retryable: true,
						cause: 'output_budget_exhausted',
						outputBudget: signal
					};
				else if (signal) outputPolicy?.pressure();
			}
			if (event.type === 'error') {
				const exhausted = event.cause === 'output_budget_exhausted';
				if (exhausted) outputPolicy?.pressure();
				const recoveryTimeAvailable =
					!request.budget ||
					request.budget.deadlineAtMs - Date.now() >= OUTPUT_RECOVERY_MIN_REMAINING_MS;
				const budgetRetry =
					exhausted &&
					isActingOutputPass(request) &&
					recoveryTimeAvailable &&
					input.mayRetry() &&
					!attemptRequest.outputBudgetRecovery &&
					(outputPolicy?.claimRecovery() ?? true);
				if (budgetRetry) {
					outcome = {
						kind: 'retry',
						budgetRecovery: {
							...request,
							reasoningEffort: 'none',
							outputBudgetRecovery: true,
							messages: [
								...request.messages,
								{
									role: 'system',
									content: `The previous pass exhausted its output budget and none of its calls executed. Emit only the next correct stage from existing evidence. Never repeat successful writes. ${outputBudgetInstruction(event.outputBudget?.limit ?? ACTING_OUTPUT_TOKENS)}`
								}
							]
						}
					};
					input.onDecided?.();
					break;
				}
				if (
					!exhausted &&
					!attemptRequest.outputBudgetRecovery &&
					event.retryable &&
					input.mayRetry()
				) {
					if (!event.cause) {
						input.capacity.markTemporarilyUnavailable(
							request.turnRunId,
							input.retryableFailureCooldownMs
						);
					}
					outcome = { kind: 'retry', budgetRecovery: null };
					input.onDecided?.();
					break;
				}
				// Tool-free synthesis can release its prose. A continuation after
				// a saved change may also release prose if this attempt never emitted
				// a tool call. Discard every fragment of an incomplete proposal.
				const recoverablePartial =
					!exhausted &&
					!attemptRequest.outputBudgetRecovery &&
					(request.toolChoice === 'none' ||
						(!buffered.some((candidate) => candidate.type === 'tool_call') &&
							outputPolicy?.canRecoverSavedWriteAnswer?.()))
						? buffered.filter((candidate) => candidate.type === 'text')
						: [];
				buffered.length = 0;
				buffered.push(
					...recoverablePartial,
					exhausted || attemptRequest.outputBudgetRecovery
						? { ...event, cause: 'output_budget_exhausted', retryable: false }
						: event
				);
				outcome = { kind: 'terminal', buffered, terminalError: true, truncated: false };
				input.onDecided?.();
				break;
			}

			if (event.type === 'text') preview?.append(event.content);
			bufferedBytes += Buffer.byteLength(JSON.stringify(event), 'utf8');
			if (bufferedBytes > MAX_BUFFERED_PROVIDER_PASS_BYTES) {
				throw providerError('provider_pass_buffer_exceeded', 'permanent');
			}
			buffered.push(event);
			if (event.type === 'tool_call' && shadowObservable) {
				try {
					appendToolCallDelta(shadowToolCalls, event.toolCall);
				} catch {
					shadowObservable = false;
				}
			}
			if (event.type === 'done') {
				let terminalError = false;
				let truncated = false;
				if (
					attemptRequest.outputBudgetRecovery &&
					!buffered.some(
						(candidate) =>
							candidate.type === 'tool_call' ||
							(candidate.type === 'text' && candidate.content.trim())
					)
				) {
					buffered.length = 0;
					buffered.push({
						type: 'error',
						error: 'Output budget recovery returned no output',
						retryable: false,
						cause: 'output_budget_exhausted'
					});
					terminalError = true;
				}
				if (
					shadowObservable &&
					detectToolCallPassTruncation(
						shadowToolCalls,
						canonicalFinishedReason(event.finishedReason),
						request.toolChoice
					)
				) {
					if (attemptRequest.outputBudgetRecovery) {
						buffered.length = 0;
						buffered.push({
							type: 'error',
							error: 'Output budget recovery returned incomplete calls',
							retryable: false,
							cause: 'output_budget_exhausted'
						});
						terminalError = true;
					} else if (input.mayRetry()) {
						outcome = { kind: 'retry', budgetRecovery: null };
						input.onDecided?.();
						break;
					} else truncated = true;
				}
				outcome = { kind: 'terminal', buffered, terminalError, truncated };
				input.onDecided?.();
				break;
			}
		}
	} finally {
		input.onDecided?.();
	}
	if (outcome) return outcome;
	const incompleteToolCall = buffered.find((event) => event.type === 'tool_call');
	if (incompleteToolCall && !attemptRequest.outputBudgetRecovery) {
		return { kind: 'incomplete', toolCall: incompleteToolCall };
	}
	throw providerError('provider_missing_done', 'unknown');
}

/**
 * Holds one complete provider pass behind an atomic boundary. Once a stream
 * opens, partial assistant output cannot be retracted, so a retryable failure
 * is discarded and retried once with a distinct physical attempt identity.
 *
 * A pass whose streamed tool calls are truncated (arguments cut off, or a
 * finish reason that contradicts the calls) is treated the same way: nothing
 * from the buffered pass has reached the executor, so it is discarded and
 * retried once. The production client already marks the truncating route as
 * failed for the turn, so the retry lands on the next model/provider. Actor
 * output-budget exhaustion is separate: one reasoning-off recovery on the
 * healthy endpoint, with no partial text or calls released.
 *
 * Hedge: while its single retry remains, an attempt carries `slowStreamHedge`.
 * When the client sees the stream stall it calls it, and the retry starts at
 * once as a backup request on another endpoint, with the first one still
 * running. The first clean, complete pass wins and the other is aborted; the
 * backup is the pass's last attempt, so if neither finishes cleanly the
 * backup's outcome stands. A pass makes at most two requests either way.
 *
 * When the client carries a live-preview port, a user-facing pass also
 * forwards its visible text to that port as it arrives, before buffering.
 * The preview is display-only: it never changes what this generator yields,
 * a retried or failed attempt sends `discard`, and a completed attempt
 * flushes its final text before any buffered event is released. A backup
 * holds its preview until it wins or the first request has failed.
 */
export async function* streamBufferedProviderPass(
	request: AgenticChatTurnProviderRequestV1,
	client: AgenticChatTurnProviderClientPortV1,
	capacity: Pick<AgenticChatProviderCapacity, 'markTemporarilyUnavailable'>,
	retryableFailureCooldownMs: number,
	outputPolicy?: ProviderOutputPolicy
): AsyncGenerator<AgenticChatTurnProviderClientEventV1> {
	const firstAttempt = request.providerAttempt ?? 1;
	let attemptRequest = request;
	const previewPort = livePreviewPortFor(request, client);
	for (let retryCount = 0; retryCount <= MAX_RETRYABLE_PROVIDER_PASS_RETRIES; retryCount += 1) {
		const providerAttempt = firstAttempt + retryCount;
		const retriesRemain = retryCount < MAX_RETRYABLE_PROVIDER_PASS_RETRIES;
		const preview = previewPort
			? new LiveTextPreviewEmitter(previewPort, request, providerAttempt)
			: null;
		// The backup takes the place of the single retry, so only an attempt that
		// still has it may start one.
		const hedgeable = retriesRemain && !attemptRequest.outputBudgetRecovery;
		const primaryLink = hedgeable ? linkAttemptSignal(request.signal) : null;
		const backup: {
			current: {
				link: ReturnType<typeof linkAttemptSignal>;
				preview: LiveTextPreviewEmitter | null;
				run: Promise<SettledProviderAttempt>;
			} | null;
		} = { current: null };
		let primaryDecided = false;
		// Once the backup has failed, the first request is the pass's last chance.
		let backupFailed = false;
		let loser: Promise<SettledProviderAttempt> | null = null;
		let announceBackup: () => void = () => undefined;
		const backupStarted = new Promise<null>((resolve) => {
			announceBackup = () => resolve(null);
		});
		try {
			const budgetRecoveryClaimable =
				isActingOutputPass(request) &&
				retriesRemain &&
				!attemptRequest.outputBudgetRecovery &&
				(outputPolicy?.canClaimRecovery?.() ?? true);
			const hedgedRequest = attemptRequest;
			const startBackup = (trigger: AgenticChatSlowStreamHedgeSignalV1) => {
				if (backup.current || primaryDecided || request.signal.aborted) return;
				const backupAttempt = providerAttempt + 1;
				const link = linkAttemptSignal(request.signal);
				const backupPreview = previewPort
					? new LiveTextPreviewEmitter(previewPort, request, backupAttempt, {
							deferred: true
						})
					: null;
				backup.current = {
					link,
					preview: backupPreview,
					run: settleProviderAttempt(
						consumeProviderAttempt({
							request,
							attemptRequest: hedgedRequest,
							client,
							clientInput: {
								...providerClientRequest({
									...hedgedRequest,
									providerAttempt: backupAttempt
								}),
								allowSlowStreamRecovery: false,
								allowRunawayReasoningCutoff: false,
								finalBufferedAttempt: true,
								hedge: {
									avoidProviderSlugs: trigger.providerSlug
										? [trigger.providerSlug]
										: [],
									trigger
								},
								signal: link.signal,
								observationSignal: request.signal
							},
							preview: backupPreview,
							capacity,
							retryableFailureCooldownMs,
							outputPolicy,
							mayRetry: () => false
						})
					).then((settled) => {
						if (!usableProviderAttempt(settled)) backupFailed = true;
						return settled;
					})
				};
				announceBackup();
			};
			const primaryRun = settleProviderAttempt(
				consumeProviderAttempt({
					request,
					attemptRequest,
					client,
					clientInput: {
						...providerClientRequest({ ...attemptRequest, providerAttempt }),
						allowSlowStreamRecovery:
							retriesRemain && !attemptRequest.outputBudgetRecovery,
						allowRunawayReasoningCutoff: budgetRecoveryClaimable,
						finalBufferedAttempt:
							!retriesRemain || attemptRequest.outputBudgetRecovery === true,
						...(primaryLink
							? {
									signal: primaryLink.signal,
									observationSignal: request.signal,
									slowStreamHedge: startBackup,
									mayAbandon: () => !backupFailed
								}
							: {})
					},
					preview,
					capacity,
					retryableFailureCooldownMs,
					outputPolicy,
					mayRetry: () => retriesRemain && backup.current === null,
					onDecided: () => {
						primaryDecided = true;
					}
				})
			);

			const firstSettled = await Promise.race([primaryRun, backupStarted]);
			const running = backup.current;
			let settled: SettledProviderAttempt;
			let chosenPreview: LiveTextPreviewEmitter | null = preview;
			if (!running) {
				settled = firstSettled ?? (await primaryRun);
			} else {
				const tagged = [
					primaryRun.then((result) => ({ fromBackup: false, result })),
					running.run.then((result) => ({ fromBackup: true, result }))
				] as const;
				const first = await Promise.race(tagged);
				let winner = first;
				if (!usableProviderAttempt(first.result)) {
					// The first request failed while the backup runs: show the backup live.
					if (!first.fromBackup) {
						preview?.discard();
						if (!request.signal.aborted) running.preview?.goLive();
					}
					const second = await tagged[first.fromBackup ? 0 : 1];
					// Neither finished cleanly: the backup was the last attempt, so it stands.
					winner =
						usableProviderAttempt(second.result) || second.fromBackup ? second : first;
				}
				if (winner.fromBackup) {
					primaryLink?.abort(new AgenticChatProviderHedgeLostError());
					preview?.discard();
					chosenPreview = running.preview;
					loser = primaryRun;
				} else {
					running.link.abort(new AgenticChatProviderHedgeLostError());
					running.preview?.discard();
					loser = running.run;
				}
				settled = winner.result;
			}

			if (!settled.ok) throw settled.error;
			const outcome = settled.outcome;
			if (outcome.kind === 'retry') {
				preview?.discard();
				if (outcome.budgetRecovery) attemptRequest = outcome.budgetRecovery;
				if (attemptRequest.outputBudgetRecovery && isActingOutputPass(request))
					yield { type: 'output_budget_recovery', providerAttempt: providerAttempt + 1 };
				continue;
			}
			if (outcome.kind === 'incomplete') {
				chosenPreview?.discard();
				yield outcome.toolCall;
				return;
			}
			// The final flush is sent before any buffered event is released, so its
			// durable floor predates this pass's own durable text.
			if (outcome.terminalError) chosenPreview?.discard();
			else chosenPreview?.finish();
			for (const event of outcome.buffered) yield event;
			return;
		} catch (error) {
			throwIfAborted(request.signal);
			if (!attemptRequest.outputBudgetRecovery) throw error;
			preview?.discard();
			yield {
				type: 'error',
				error: 'Output budget recovery could not finish',
				retryable: false,
				cause: 'output_budget_exhausted'
			};
			return;
		} finally {
			// Retried, thrown, aborted, or abandoned: the attempt's preview is void.
			// A no-op once the attempt already flushed or discarded.
			preview?.discard();
			backup.current?.preview?.discard();
			primaryLink?.release();
			backup.current?.link.release();
			if (loser) await settleBriefly(loser, HEDGE_LOSER_SETTLE_MS);
		}
	}
}

let livePreviewPassCounter = 0;

/**
 * Throttled, cumulative, fire-and-forget preview of one physical pass attempt.
 * The first delta is sent immediately; later ones at most once per interval
 * (a trailing timer sends the latest text); `finish` flushes at pass end.
 */
class LiveTextPreviewEmitter {
	private readonly passKey: string;
	private text = '';
	private textBytes = 0;
	private capped = false;
	private sentText: string | null = null;
	private lastSentAtMs: number | null = null;
	private timer: NodeJS.Timeout | null = null;
	private closed = false;
	/** A backup request's preview: held until `goLive` or `finish`. */
	private deferred: boolean;

	constructor(
		private readonly port: AgenticChatLiveTextPreviewPortV1,
		private readonly request: AgenticChatTurnProviderRequestV1,
		providerAttempt: number,
		options: { deferred?: boolean } = {}
	) {
		this.deferred = options.deferred === true;
		livePreviewPassCounter += 1;
		this.passKey = [
			request.logicalProviderRound,
			request.passRole ?? 'acting',
			providerAttempt,
			livePreviewPassCounter
		].join('.');
	}

	append(delta: string): void {
		if (this.closed || this.capped || !delta) return;
		const room = AGENTIC_CHAT_LIVE_TEXT_PREVIEW_MAX_BYTES - this.textBytes;
		const deltaBytes = Buffer.byteLength(delta, 'utf8');
		if (deltaBytes > room) {
			const fitted = utf8Prefix(delta, room);
			this.text += fitted;
			this.textBytes += Buffer.byteLength(fitted, 'utf8');
			this.capped = true;
		} else {
			this.text += delta;
			this.textBytes += deltaBytes;
		}
		if (!this.deferred) this.schedule();
	}

	/** Start showing a held preview (the request it races has failed). */
	goLive(): void {
		if (this.closed || !this.deferred) return;
		this.deferred = false;
		if (this.text) this.schedule();
	}

	/** Pass completed: send the final text now and close. */
	finish(): void {
		if (this.closed) return;
		this.send();
		this.close();
	}

	/** Attempt void (retry, error, abort): retract anything already shown. */
	discard(): void {
		if (this.closed) return;
		this.close();
		if (this.sentText === null) return;
		this.publish('discard', '');
	}

	private schedule(): void {
		const now = Date.now();
		if (
			this.lastSentAtMs === null ||
			now - this.lastSentAtMs >= LIVE_TEXT_PREVIEW_INTERVAL_MS
		) {
			this.send();
			return;
		}
		if (this.timer) return;
		this.timer = setTimeout(
			() => {
				this.timer = null;
				if (!this.closed) this.send();
			},
			LIVE_TEXT_PREVIEW_INTERVAL_MS - (now - this.lastSentAtMs)
		);
		this.timer.unref?.();
	}

	private send(): void {
		this.clearTimer();
		if (!this.text || this.text === this.sentText) return;
		this.sentText = this.text;
		this.lastSentAtMs = Date.now();
		this.publish('streaming', this.text);
	}

	private publish(state: 'streaming' | 'discard', text: string): void {
		try {
			this.port.publish({
				turnRunId: this.request.turnRunId,
				executionGeneration: this.request.executionGeneration,
				passKey: this.passKey,
				text,
				state
			});
		} catch {
			// Display-only: a preview failure can never touch the pass.
		}
	}

	private close(): void {
		this.closed = true;
		this.clearTimer();
	}

	private clearTimer(): void {
		if (!this.timer) return;
		clearTimeout(this.timer);
		this.timer = null;
	}
}

/** Longest prefix of `text` within `maxBytes` UTF-8 bytes, never splitting a code point. */
function utf8Prefix(text: string, maxBytes: number): string {
	let bytes = 0;
	let end = 0;
	for (const char of text) {
		const charBytes = Buffer.byteLength(char, 'utf8');
		if (bytes + charBytes > maxBytes) break;
		bytes += charBytes;
		end += char.length;
	}
	return text.slice(0, end);
}
