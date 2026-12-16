// apps/worker/src/workers/agentic-chat/provider/repair-policy.ts
import { isValidUUID } from '@buildos/shared-types';

import {
	AGENTIC_CHAT_REVIEWER_CONTROL_TOOL_NAMES,
	REQUEST_TURN_CLARIFICATION_TOOL_NAME
} from '@buildos/agentic-chat-runtime/catalog';
import {
	parseToolArguments,
	plainDuration,
	plainTaskPriority,
	plainTaskState,
	type WriteLedgerEntry
} from '@buildos/agentic-chat-runtime/loop';
import { AGENTIC_CHAT_REVIEWED_MUTATION_SPECS_V1 } from '../mutations/tool-catalog';
import { isAgenticChatProductionReadToolNameV1 } from '../tools/execution-adapter';
import type { AgenticChatTurnProviderRequestV1, AgenticChatTurnProviderToolV1 } from './contracts';
import { appendSystemInstruction } from './request-builders';
import type { CompletedProviderToolCall } from './stream-tool-calls';
import { type TurnPhase, surfaceFor } from './turn-phase';

const UNAVAILABLE_SKILL_REPAIR_TOOL_NAMES = new Set(['skill_load', 'skill_search']);
const REVIEWER_ONLY_CONTROL_TOOL_NAMES = new Set<string>(AGENTIC_CHAT_REVIEWER_CONTROL_TOOL_NAMES);

/**
 * A completion with neither text nor tool calls (2026-09-22 gate, case 2: an
 * empty final pass turned five saved creates into a permanent failure). One
 * bounded re-ask; the second empty reply still fails the pass.
 */
export function buildEmptyReplyRepairRequest(
	request: AgenticChatTurnProviderRequestV1
): AgenticChatTurnProviderRequestV1 | null {
	if (request.emptyReplyRepairAttempted) return null;
	return appendSystemInstruction(
		{
			...request,
			logicalProviderRound: request.logicalProviderRound + 1,
			passRole: 'repair',
			repairReason: { kind: 'empty_reply' },
			emptyReplyRepairAttempted: true,
			// An empty reply usually means hidden reasoning consumed the whole output
			// cap (book loop t01: 4,000/4,000 reasoning tokens). Re-asking with
			// thinking on starved identically — even at `effort: low`, which
			// DeepSeek V4.1 Flash ignores — so the repair answers without it.
			reasoningEffort: 'none'
		},
		'The previous reply was empty: no text and no tool calls reached the user. Answer now from the actual saved receipts and returned IDs. Never replay successful writes. If work the user requested remains, call the mutation tools for it now (the system holds complex batches for independent review) or say exactly what remains undone; describing a change does not stage or save it. Do not reply with an empty message.'
	);
}

/**
 * The acting model sees reviewer approvals in its own transcript and may
 * imitate them. One bounded repair restores the acting surface and makes the
 * reviewer/actor ownership explicit without discarding the batch under review.
 */
export function buildReviewerMimicryRepairRequest(
	request: AgenticChatTurnProviderRequestV1,
	calls: readonly CompletedProviderToolCall[]
): AgenticChatTurnProviderRequestV1 | null {
	if (request.unavailableSkillRepairAttempted || calls.length === 0) return null;
	const advertisedNames = new Set(request.tools.map((tool) => tool.function.name));
	const rejectedCalls = calls.filter((call) => !advertisedNames.has(call.name));
	if (
		rejectedCalls.length === 0 ||
		!rejectedCalls.every((call) => REVIEWER_ONLY_CONTROL_TOOL_NAMES.has(call.name))
	) {
		return null;
	}
	const names = Array.from(new Set(rejectedCalls.map((call) => call.name))).sort();
	return appendSystemInstruction(
		{
			...request,
			logicalProviderRound: request.logicalProviderRound + 1,
			passRole: 'repair',
			repairReason: { kind: 'reviewer_control_called', tools: names },
			unavailableSkillRepairAttempted: true
		},
		[
			`${names.join(', ')} ${names.length === 1 ? 'is a reviewer-only control and was' : 'are reviewer-only controls and were'} rejected without execution: the independent reviewer calls it, never you.`,
			'For an approved complex contract, you propose mutation calls and the reviewer approves the exact batch. Continue with the tools present in this request: propose the remaining mutations for the approved contract, or finish with your answer if every outcome is already executed.'
		].join(' ')
	);
}

/**
 * What the repair restores for the phase the acting model is on. The repair
 * restores the surface that phase legitimately owns rather than the one the
 * model wished it had, so a work tool called from the read-only phase gets
 * reads back, not writes.
 */
export type SurfaceRepairContext = {
	phase: TurnPhase;
};

/**
 * A work tool that exists in the worker's executable catalog (or on the
 * admitted surface) but is absent from the current reduced pass is a surface
 * mismatch, not an invented name. Tracker 70 ratified that as a permanent
 * turn kill; production then showed it firing after six paid control rounds
 * and after a durable project create (turn-executor audit 2026-09-02, findings
 * 2 and 6). One bounded repair restores the surface that the current phase
 * owns and names the callable tools. Names that exist nowhere still fail
 * closed; skill and reviewer-only names keep their own repairs.
 */
export function buildUnavailableSurfaceToolRepairRequest(
	request: AgenticChatTurnProviderRequestV1,
	calls: readonly CompletedProviderToolCall[],
	admittedTools: readonly AgenticChatTurnProviderToolV1[],
	context: SurfaceRepairContext
): AgenticChatTurnProviderRequestV1 | null {
	if (request.unavailableSkillRepairAttempted || calls.length === 0) return null;
	const advertisedNames = new Set(request.tools.map((tool) => tool.function.name));
	const rejectedCalls = calls.filter((call) => !advertisedNames.has(call.name));
	if (rejectedCalls.length === 0) return null;
	const admittedNames = new Set(admittedTools.map((tool) => tool.function.name));
	const existsInWorkerCatalog = (name: string): boolean =>
		admittedNames.has(name) ||
		isAgenticChatProductionReadToolNameV1(name) ||
		Object.hasOwn(AGENTIC_CHAT_REVIEWED_MUTATION_SPECS_V1, name);
	if (
		rejectedCalls.some(
			(call) =>
				UNAVAILABLE_SKILL_REPAIR_TOOL_NAMES.has(call.name) ||
				REVIEWER_ONLY_CONTROL_TOOL_NAMES.has(call.name) ||
				!existsInWorkerCatalog(call.name)
		)
	) {
		return null;
	}
	const rejectedNames = Array.from(new Set(rejectedCalls.map((call) => call.name))).sort();
	const phase = surfaceRepairKind(context);
	const surface = surfaceFor(context.phase, admittedTools, {
		repair: true,
		requestTools: request.tools
	});
	if (!surface || surface.tools.length === 0) return null;
	const callableNames = surface.tools.map((tool) => tool.function.name);
	const stillUnavailable = rejectedNames.filter((name) => !callableNames.includes(name));
	const rejection =
		rejectedNames.length === 1
			? `${rejectedNames[0]} was unavailable on the previous pass. That call did not execute.`
			: `${rejectedNames.join(', ')} were unavailable on the previous pass. Those calls did not execute.`;
	const guidance = (() => {
		switch (phase) {
			case 'post_read_only':
				return [
					'This turn was declared read-only. Answer from the available reads.',
					...(callableNames.includes(REQUEST_TURN_CLARIFICATION_TOOL_NAME)
						? ['Use request_turn_clarification if a required choice is unresolved.']
						: []),
					'If a requested change was not made, tell the user.'
				].join(' ');
			case 'opening':
				return 'Call the needed tool now if it is on this surface. For a commissioned change, propose the concrete calls whose arguments are known. The worker independently reviews stages when needed. Wait for a saved result before proposing a stage that needs its ID.';
		}
	})();
	return appendSystemInstruction(
		{
			...request,
			...surface,
			providerRound: 'synthesis',
			passRole: 'repair',
			repairReason: { kind: 'tool_not_on_surface', tools: rejectedNames },
			logicalProviderRound: request.logicalProviderRound + 1,
			unavailableSkillRepairAttempted: true
		},
		[
			`Tool surface repair: ${rejection}`,
			`The tools callable in this pass are exactly: ${callableNames.join(', ')}.`,
			...(stillUnavailable.length
				? [`Do not call ${stillUnavailable.join(' or ')} on this surface.`]
				: []),
			guidance
		].join(' ')
	);
}

/** Which guidance the repair carries; the tool list itself comes from `surfaceFor`. */
function surfaceRepairKind(context: SurfaceRepairContext): 'opening' | 'post_read_only' {
	return context.phase === 'read_only_declared' ? 'post_read_only' : 'opening';
}

const MAX_BUDGET_SYNTHESIS_RECEIPTS = 20;
const MAX_BUDGET_SYNTHESIS_UNFINISHED = 10;

/**
 * The answer that ends a turn which spent its whole provider-pass budget.
 * Everything already executed is durable and the user has to be told exactly
 * that much: the receipts name what really happened, and the instruction
 * forbids both inventing more and quietly dropping what was not done. A turn
 * that ran out of passes used to end in a bare failure or in prose written
 * from intent rather than from effects.
 */
export function buildProviderPassBudgetSynthesisInstruction(
	ledger: readonly WriteLedgerEntry[],
	unfinished: readonly string[]
): string {
	return buildReceiptGroundedSynthesisInstruction(
		'This turn has reached its limit on model passes. No further tool call can run, and nothing else will execute after this answer.',
		ledger,
		unfinished
	);
}

const MAX_REJECTED_CALL_ERROR_CHARS = 400;

/**
 * The answer that ends a turn whose last tool call could not be validated
 * even after the bounded repair rounds. Nothing durable rides on the rejected
 * call, so instead of a bare `provider_tool_validation_repair_exhausted`
 * failure (the user saw "An error occurred while streaming" in the 2026-09-04
 * DST case) the turn ends on a receipt-grounded prose answer: what already
 * happened, what the rejected call was trying to do, and what was not done.
 */
export function buildValidationRepairExhaustedSynthesisInstruction(
	ledger: readonly WriteLedgerEntry[],
	unfinished: readonly string[],
	rejected: readonly { toolName: string; errors: readonly string[] }[]
): string {
	const described = rejected
		.slice(0, 3)
		.map(
			(call) =>
				`${call.toolName}${call.errors[0] ? ` (${call.errors[0].slice(0, MAX_REJECTED_CALL_ERROR_CHARS)})` : ''}`
		)
		.join('; ');
	const lead = [
		`The last tool call could not be validated after the allowed corrections${described ? `: ${described}` : ''}. That call did not run and no further tool call can run in this turn.`,
		'If that call was a clarification question, ask the user the question in plain prose now, naming each choice.'
	].join(' ');
	return buildReceiptGroundedSynthesisInstruction(lead, ledger, unfinished);
}

/**
 * The answer that ends a batch which only half landed. Same receipt-grounded
 * closing pass as the pass ceiling, with the reason the turn is ending changed:
 * a failed durable call is never silently retried, so the user has to be told
 * which effects are real and which were not made (partial mutation recovery,
 * incident 2026-07-31).
 */
export function buildPartialMutationBatchSynthesisInstruction(
	ledger: readonly WriteLedgerEntry[]
): string {
	return buildReceiptGroundedSynthesisInstruction(
		'A durable call in this batch failed after an earlier one had already been recorded. No further tool call can run, and the failed call is not retried after this answer.',
		ledger,
		[]
	);
}

function buildReceiptGroundedSynthesisInstruction(
	lead: string,
	ledger: readonly WriteLedgerEntry[],
	unfinished: readonly string[]
): string {
	const receipts = ledger.slice(0, MAX_BUDGET_SYNTHESIS_RECEIPTS).map(describeWriteReceipt);
	const remaining = unfinished
		.filter((entry) => entry.trim().length > 0)
		.slice(0, MAX_BUDGET_SYNTHESIS_UNFINISHED);
	return [
		lead,
		receipts.length > 0
			? `Durable effects actually recorded this turn: ${receipts.join('; ')}.`
			: 'No durable change was recorded in this turn.',
		...(remaining.length > 0
			? [`Commissioned outcomes with no successful effect: ${remaining.join('; ')}.`]
			: []),
		'Answer the user now in plain prose. State exactly what was done using those receipts and nothing beyond them, and say plainly which part of the request was not done. Do not claim or imply an unrecorded change, do not promise to continue in the background, and do not narrate internal review, contracts, or limits.'
	].join(' ');
}

function describeWriteReceipt(entry: WriteLedgerEntry): string {
	const target = entry.title ?? entry.entityId ?? entry.entityKind ?? '';
	return [
		entry.status === 'success' ? 'succeeded' : 'failed',
		`${entry.toolName}${target ? ` (${target})` : ''}`
	].join(': ');
}

/**
 * Ledger text shown to the user: one line, no markdown or markup, bounded.
 * Square brackets are part of people's own names ("[QA] Cedar House") and only
 * become markup as a link (`](`) or a leading checkbox, so they go in those two
 * cases alone.
 */
export function cleanReceiptText(text: string): string {
	const line = text.replace(/[\r\n]+/g, ' ').trim();
	const bracketsAreMarkup = line.includes('](') || /^\[[ xX]\]/.test(line);
	return line
		.replace(bracketsAreMarkup ? /[\\`*_<>[\]]/g : /[\\`*_<>]/g, '')
		.trim()
		.slice(0, 240);
}

const DIRECT_WRITE_RECEIPT_VERBS: Readonly<Record<string, string>> = {
	create: 'created',
	update: 'updated',
	delete: 'deleted',
	move: 'moved',
	link: 'linked',
	unlink: 'unlinked',
	organize: 'reorganized',
	set: 'set',
	assign: 'assigned',
	complete: 'completed',
	archive: 'archived',
	restore: 'restored',
	tag: 'tagged'
};

/** Ledger entity kinds whose raw name reads poorly to a user. */
const DIRECT_WRITE_RECEIPT_KINDS: Readonly<Record<string, string>> = {
	event: 'calendar event',
	calendar: 'project calendar',
	asset: 'image',
	entity: 'item'
};

/**
 * Names of the homes a global turn could file into, by project id (from the workspace
 * finder's picks; the Workspace reads "your Workspace"). Empty in a project chat, where
 * every new record's home is the open project and naming it would be noise.
 */
export type DirectWriteHomeNames = ReadonlyMap<string, string>;

/** Kinds whose saved values a receipt spells out. Calendar times need a zone and stay out. */
const RECEIPT_DETAIL_KINDS = new Set(['task', 'document', 'goal', 'plan', 'milestone', 'risk']);

/** Tools whose result is the saved record itself, which is what makes a link to it checkable. */
const RECEIPT_LINK_TOOLS = new Set([
	'create_onto_task',
	'update_onto_task',
	'create_onto_document',
	'update_onto_document'
]);

/** Arguments that steer a save without being a change the user would name. */
const RECEIPT_SILENT_FIELDS = new Set(['props', 'calendar_sync', 'type_key']);

const RECEIPT_DAY = new Intl.DateTimeFormat('en-US', {
	year: 'numeric',
	month: 'long',
	day: 'numeric',
	timeZone: 'UTC'
});

/** "September 22, 2026" for a `YYYY-MM-DD` day. An instant needs a zone, so it gives null. */
function receiptDay(value: string | undefined): string | null {
	const match = value ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null;
	if (!match) return null;
	const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
	return Number.isFinite(date.valueOf()) ? RECEIPT_DAY.format(date) : null;
}

/**
 * The values a save set, in the words the app uses for them. Reads only structured
 * ledger fields: what the call asked for, and what the server says it changed.
 */
function describeSavedValues(entry: WriteLedgerEntry): string[] {
	if (!RECEIPT_DETAIL_KINDS.has(entry.entityKind ?? '')) return [];
	const isUpdate = entry.action === 'update';
	if (!isUpdate && entry.action !== 'create') return [];
	const values = entry.changedValues ?? {};
	const changed = new Set([...(entry.changedFields ?? []), ...(entry.savedFieldChanges ?? [])]);
	const details: string[] = [];
	const told = new Set<string>(RECEIPT_SILENT_FIELDS);
	const tell = (field: string, created: string | null, updated: string | null) => {
		told.add(field);
		if (!changed.has(field)) return;
		const text = isUpdate ? updated : created;
		if (text) details.push(text);
	};

	const dueDay =
		(entry.dueDateDisplay ? cleanReceiptText(entry.dueDateDisplay) : null) ??
		receiptDay(entry.dueDate) ??
		receiptDay(values.due_at);
	const dueCleared = values.due_at === 'null';
	tell(
		'due_at',
		dueDay && !dueCleared ? `due ${dueDay}` : null,
		dueCleared ? 'due date cleared' : dueDay ? `due date set to ${dueDay}` : 'due date updated'
	);
	const startDay = receiptDay(values.start_at);
	tell(
		'start_at',
		startDay ? `starts ${startDay}` : null,
		values.start_at === 'null'
			? 'start date cleared'
			: startDay
				? `start date set to ${startDay}`
				: 'start date updated'
	);
	const priority = plainTaskPriority(values.priority);
	tell(
		'priority',
		priority ? `${priority} priority` : null,
		priority ? `priority set to ${priority}` : 'priority updated'
	);
	const state = cleanReceiptText(plainTaskState(values.state_key) ?? '');
	tell('state_key', null, state ? `status set to ${state}` : 'status updated');
	const estimate = plainDuration(values['props.duration_minutes']);
	tell(
		'props.duration_minutes',
		estimate ? `${estimate} estimate` : null,
		estimate ? `estimate set to ${estimate}` : 'estimate updated'
	);
	tell('title', null, 'title updated');
	tell('name', null, 'name updated');
	tell('description', null, 'description updated');
	tell('content', null, 'content updated');
	const assignees = ['assignee_actor_ids', 'assignee_handles'].some((field) =>
		changed.has(field)
	);
	told.add('assignee_actor_ids').add('assignee_handles');
	if (assignees) details.push(isUpdate ? 'assignees updated' : 'assigned');
	// An update never hides a change it cannot name.
	if (isUpdate && [...changed].some((field) => !told.has(field))) {
		details.push('other details updated');
	}
	return details;
}

function receiptRecordLink(entry: WriteLedgerEntry): string | null {
	if (
		!entry.entityId ||
		!entry.projectId ||
		(entry.entityKind !== 'task' && entry.entityKind !== 'document') ||
		!(entry.createdInProject || RECEIPT_LINK_TOOLS.has(entry.toolName)) ||
		entry.stateKey === 'archived' ||
		!isValidUUID(entry.projectId) ||
		!isValidUUID(entry.entityId)
	) {
		return null;
	}
	return `[Open ${entry.entityKind}](/projects/${entry.projectId}/${entry.entityKind}s/${entry.entityId})`;
}

/** Titles of the records this turn saved, by id, so a link can name both of its ends. */
type DirectWriteTitles = ReadonlyMap<string, string>;

function directWriteTitles(ledger: readonly WriteLedgerEntry[]): DirectWriteTitles {
	const titles = new Map<string, string>();
	for (const entry of ledger) {
		const title = entry.title ? cleanReceiptText(entry.title) : '';
		if (entry.status === 'success' && entry.entityId && title) {
			titles.set(entry.entityId, title);
		}
	}
	return titles;
}

type DirectWriteParts = { change: string; link: string | null };

function describeDirectWriteParts(
	entry: WriteLedgerEntry,
	homes?: DirectWriteHomeNames,
	titles?: DirectWriteTitles
): DirectWriteParts {
	const line = describeDirectWriteChange(entry, titles);
	// A new record says where it went (2026-11-13: a brain dump filed four things into
	// three homes and the reply named none of them). Updates stay where they already were.
	const home =
		entry.createdInProject ??
		(entry.action === 'create' && entry.projectId ? homes?.get(entry.projectId) : undefined);
	const where = home && cleanReceiptText(home) ? ` in ${cleanReceiptText(home)}` : '';
	const details = describeSavedValues(entry);
	const change =
		entry.action === 'update'
			? `${line}${details.length ? `: ${details.join('; ')}` : ''}`
			: `${line}${where}${details.length ? ` (${details.join(', ')})` : ''}`;
	return { change, link: receiptRecordLink(entry) };
}

function directWriteSentence({ change, link }: DirectWriteParts): string {
	return `${change.charAt(0).toUpperCase()}${change.slice(1)}.${link ? ` ${link}` : ''}`;
}

function describeDirectWrite(entry: WriteLedgerEntry, homes?: DirectWriteHomeNames): string {
	const { change, link } = describeDirectWriteParts(entry, homes);
	return link ? `${change}. ${link}` : change;
}

function describeDirectWriteChange(entry: WriteLedgerEntry, titles?: DirectWriteTitles): string {
	if (entry.toolName === 'record_knowledge') return 'saved the knowledge entry';
	if (entry.toolName === 'create_task_document') return 'linked the document to the task';
	const verb = DIRECT_WRITE_RECEIPT_VERBS[entry.action ?? ''] ?? 'saved';
	const rawKind = entry.entityKind ?? 'item';
	if (rawKind === 'relationship') {
		const from = titles?.get(entry.changedValues?.src_id ?? '');
		const to = titles?.get(entry.changedValues?.dst_id ?? '');
		if (entry.action === 'link' && from && to) {
			return entry.changedValues?.rel === 'depends_on'
				? `“${from}” now depends on “${to}”`
				: `linked “${from}” to “${to}”`;
		}
		return `${verb} the items`;
	}
	const kind = DIRECT_WRITE_RECEIPT_KINDS[rawKind] ?? rawKind.replace(/_/g, ' ');
	const title = entry.title ? cleanReceiptText(entry.title) : '';
	const target = title
		? `${kind} “${title}”`
		: `${entry.action === 'create' ? 'a new' : 'the'} ${kind}`;
	const parentTitle =
		entry.action === 'move' && entry.parentTitle ? cleanReceiptText(entry.parentTitle) : '';
	return `${verb} ${target}${parentTitle ? ` into “${parentTitle}”` : ''}`;
}

/**
 * The closing answer for a simple direct write whose every call landed,
 * rendered instead of a tool-free model pass: `Done. Created task “Draft Q3
 * plan” (due September 15, 2026). [Open task](…)` for one receipt, a list for
 * more. Built only from the durable ledger (action, kind, title, the values
 * set, the saved record's address) with the same sanitizing as the last-resort
 * receipt, so it never names tools, fields, contracts, or review. Null unless
 * every entry succeeded.
 */
const DOCUMENT_TEXT_TOOLS: ReadonlySet<string> = new Set([
	'create_onto_document',
	'update_onto_document'
]);
const DOCUMENT_TEXT_ARGUMENTS = ['content', 'edits', 'section_edits'] as const;

/**
 * True when a save this turn put text into a document that the assistant wrote
 * itself (a rewrite, a draft), as opposed to text the user supplied word for
 * word (`content_source: 'user_verbatim'`). "Done. Updated document: content
 * updated." does not answer that request: the user has to open the document to
 * see what was written (live writer battery, 2026-12-15: "give it more of a
 * story feel" got exactly that reply). Such a turn closes with the model's own
 * reply, which can show the new text.
 */
export function savedAssistantWrittenDocumentText(
	executions: readonly {
		toolCall: { function: { name: string; arguments?: unknown } };
		result: { success?: boolean };
	}[]
): boolean {
	return executions.some(({ toolCall, result }) => {
		if (!result.success || !DOCUMENT_TEXT_TOOLS.has(toolCall.function.name)) return false;
		const { args } = parseToolArguments(toolCall.function.arguments);
		return (
			args.content_source !== 'user_verbatim' &&
			DOCUMENT_TEXT_ARGUMENTS.some((name) => args[name] !== undefined && args[name] !== null)
		);
	});
}

/** Calendar outcomes of a save that left every calendar event as it was. */
const CALENDAR_UNTOUCHED: ReadonlySet<string> = new Set(['skipped', 'unchanged']);

export function renderDirectWriteReceipt(
	ledger: readonly WriteLedgerEntry[],
	homes?: DirectWriteHomeNames
): string | null {
	if (ledger.length === 0 || ledger.some((entry) => entry.status !== 'success')) return null;
	const titles = directWriteTitles(ledger);
	const parts = ledger.map((entry) => describeDirectWriteParts(entry, homes, titles));
	// "Nothing else" is a claim about the whole turn: only updates whose changes are
	// all listed above can make it. A document update is never one (the receipt says
	// "content updated", which covers a one-word fix and a full rewrite alike), and
	// neither is a save that also touched the calendar.
	const nothingElse = ledger.every(
		(entry) =>
			entry.action === 'update' &&
			entry.entityKind !== 'document' &&
			(!entry.calendarSync || CALENDAR_UNTOUCHED.has(entry.calendarSync)) &&
			describeSavedValues(entry).length > 0
	)
		? 'Nothing else was changed.'
		: null;
	if (parts.length === 1) {
		const { change, link } = parts[0]!;
		return [`Done. ${directWriteSentence({ change, link: null })}`, nothingElse, link]
			.filter(Boolean)
			.join(' ');
	}
	const list = ['Done:', ...parts.map((part) => `- ${directWriteSentence(part)}`)].join('\n');
	return nothingElse ? `${list}\n\n${nothingElse}` : list;
}

/**
 * Closing instruction for a finished turn whose new project the model marked as
 * a build request: the user asked BuildOS to build the thing itself, and the
 * reply has to say it did not. Counted from the durable ledger, so a turn that
 * saved no tasks is told to name none.
 */
export function buildBuildRequestClosingInstruction(ledger: readonly WriteLedgerEntry[]): string {
	const tasks = ledger.filter(
		(entry) =>
			entry.status === 'success' && entry.action === 'create' && entry.entityKind === 'task'
	).length;
	return [
		'The user asked BuildOS to build the finished thing itself. BuildOS organizes and tracks work; it cannot build it. Everything set up this turn is saved and no further tool call can run.',
		'Reply now in short plain prose. First, one sentence that BuildOS cannot build it itself. Then what you set up instead, using only the saved results above.',
		tasks > 0
			? `${tasks} ${tasks === 1 ? 'task was' : 'tasks were'} created: name the one to start with.`
			: 'No tasks were created: name no task, and offer to break the work into steps when they ask.',
		'End by saying they do the building in their own tools and tell you what changed. No apology and no list of other products.'
	].join(' ');
}

/** A failed model pass cannot establish whether an earlier unconfirmed write committed. */
export function renderOutputBudgetFailure(
	ledger: readonly WriteLedgerEntry[],
	unfinished: readonly string[]
): string {
	const receipt = renderWriteReceiptFallback(ledger, unfinished, 'These changes were saved:');
	if (receipt)
		return `${receipt}\n\nThe generation limit prevented the next batch from finishing.`;
	const savedStatus = ledger.length
		? 'No saved changes are confirmed. Check the affected records before retrying.'
		: 'Nothing was saved.';
	return `${savedStatus} The generation limit prevented this request from finishing. No further work is running.`;
}

/** Only the confirmed portion of a mixed answer. The terminal guard appends
 * the missing outcomes from the reviewed checklist after this line. */
export function renderConfirmedChanges(
	ledger: readonly WriteLedgerEntry[],
	homes?: DirectWriteHomeNames
): string | null {
	if (!ledger.length || ledger.some((entry) => entry.status !== 'success')) return null;
	// Links are named by the titles of the records this turn saved, and several
	// changes read as a list (live 2026-12-15: eight changes ran together as one
	// paragraph ending in "Linked the items. Linked the items. Linked the items.").
	const titles = directWriteTitles(ledger);
	const sentences = ledger.map((entry) =>
		directWriteSentence(describeDirectWriteParts(entry, homes, titles))
	);
	return sentences.length === 1
		? sentences[0]!
		: ['Saved:', ...sentences.map((sentence) => `- ${sentence}`)].join('\n');
}

/** Last-resort user receipt, rendered only from this turn's durable ledger. */
export function renderWriteReceiptFallback(
	ledger: readonly WriteLedgerEntry[],
	unfinished: readonly string[],
	introduction = 'I saved these changes, but could not finish the response:'
): string | null {
	const succeeded = ledger.filter((entry) => entry.status === 'success');
	if (succeeded.length === 0) return null;
	const clean = cleanReceiptText;
	const verbs: Record<string, string> = {
		create: 'Created',
		update: 'Updated',
		delete: 'Deleted',
		move: 'Moved',
		link: 'Linked',
		unlink: 'Unlinked',
		set: 'Set',
		tag: 'Tagged',
		reorganize: 'Reorganized'
	};
	const receipt = (entry: WriteLedgerEntry) => {
		if (entry.createdInProject) return describeDirectWrite(entry);
		if (entry.toolName === 'record_knowledge') return 'Saved to knowledge';
		if (entry.toolName === 'create_task_document')
			return entry.title
				? `Linked document “${clean(entry.title)}” to the task`
				: 'Linked the document to the task';
		const target = clean(entry.title ?? entry.entityId ?? entry.entityKind ?? 'item');
		return `${verbs[entry.action ?? ''] ?? 'Saved'} ${entry.entityKind ?? 'item'}: ${target}`;
	};
	const failed = ledger.filter((entry) => entry.status === 'failure');
	return [
		introduction,
		'',
		...succeeded.map((entry) => `- ${receipt(entry)}`),
		...(failed.length
			? [
					'',
					'These changes did not succeed:',
					...failed.map(
						(entry) =>
							`- ${clean(entry.title ?? entry.entityId ?? entry.entityKind ?? 'item')}`
					)
				]
			: []),
		...(unfinished.length
			? [
					'',
					'These requested outcomes are not confirmed complete:',
					...unfinished.map((text) => `- ${clean(text)}`)
				]
			: []),
		'',
		'No further work is running. Check the saved items before retrying the remaining work.'
	].join('\n');
}
