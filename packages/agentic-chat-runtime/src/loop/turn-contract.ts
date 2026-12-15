// packages/agentic-chat-runtime/src/loop/turn-contract.ts
import type { ChatToolCall, ChatToolResult, JsonObject } from '@buildos/shared-types';
import {
	AGENTIC_CHAT_STANDARD_CONTROL_TOOL_DEFINITIONS_V1,
	AGENTIC_CHAT_STANDARD_CONTROL_TOOL_NAMES_V1,
	CANCEL_TURN_CONTRACT_TOOL_NAME,
	DECLARE_READ_ONLY_TURN_TOOL_NAME,
	DECLARE_TURN_CONTRACT_TOOL_NAME,
	REQUEST_TURN_CLARIFICATION_TOOL_NAME,
	type AgenticChatStandardControlToolNameV1
} from '../catalog/definitions/controls';
import type { FastToolExecution } from './shared';
import { parseToolArguments } from './tool-arguments';
import { didGatewayExecSucceed, isWriteLedgerToolExecution } from './tool-classification';
import { TABLE_WRITE_TOOL_NAMES, buildWriteLedger, type WriteLedgerEntry } from './write-ledger';

export {
	AGENTIC_CHAT_STANDARD_CONTROL_TOOL_DEFINITIONS_V1,
	AGENTIC_CHAT_STANDARD_CONTROL_TOOL_NAMES_V1,
	CANCEL_TURN_CONTRACT_TOOL_NAME,
	DECLARE_READ_ONLY_TURN_TOOL_NAME,
	DECLARE_TURN_CONTRACT_TOOL_NAME,
	REQUEST_TURN_CLARIFICATION_TOOL_NAME,
	type AgenticChatStandardControlToolNameV1
};

export const FASTCHAT_PENDING_TURN_CONTRACT_METADATA_KEY = 'fastchat_pending_turn_contract';

const AGENTIC_CHAT_STANDARD_CONTROL_TOOL_NAME_SET_V1 = new Set<string>(
	AGENTIC_CHAT_STANDARD_CONTROL_TOOL_NAMES_V1
);

export function isAgenticChatStandardControlToolNameV1(
	value: unknown
): value is AgenticChatStandardControlToolNameV1 {
	return typeof value === 'string' && AGENTIC_CHAT_STANDARD_CONTROL_TOOL_NAME_SET_V1.has(value);
}

export type AgenticChatStandardControlExecutionV1 =
	| {
			success: true;
			result: UnknownRecord;
			requiresUserAction: boolean;
	  }
	| {
			success: false;
			result: null;
			error: string;
			requiresUserAction: false;
	  };

export const TURN_CONTRACT_ACTIONS = [
	'create',
	'update',
	'move',
	'organize',
	'link',
	'unlink',
	'delete',
	'schedule',
	'set',
	'assign',
	'complete',
	'archive',
	'restore',
	'tag'
] as const;

export type TurnContractAction = (typeof TURN_CONTRACT_ACTIONS)[number];

export const TURN_CONTRACT_ENTITY_KINDS = [
	'project',
	'task',
	'document',
	'event',
	'goal',
	'plan',
	'milestone',
	'risk',
	'relationship',
	'calendar',
	'knowledge',
	'entity'
] as const;

export type TurnContractEntityKind = (typeof TURN_CONTRACT_ENTITY_KINDS)[number];

/**
 * A durable field value an outcome sets on every one of its targets. Targets
 * that receive different values belong in separate outcomes, so an
 * independent reviewer can tell "mark A and B done" from "make C top priority".
 */
export type TurnContractChange = {
	field: string;
	value: string;
};

export type TurnContractOutcome = {
	id: string;
	action: TurnContractAction;
	entityKind: TurnContractEntityKind;
	description?: string;
	targetIds: string[];
	requiredFields: string[];
	/** Present only when declared; every change field is also a required field. */
	changes?: TurnContractChange[];
	minimumSuccessfulEffects: number;
	/**
	 * Symbolic name for the entity a `create` outcome will produce. Code binds it
	 * to the created id after execution so later outcomes can reference a
	 * destination that does not exist at declaration time.
	 */
	label?: string;
	/**
	 * For `move`/`organize` outcomes: the destination is the entity created by the
	 * same-contract outcome carrying this label.
	 */
	parentLabel?: string;
	/** Link endpoints created by labelled outcomes in the same contract. */
	srcLabel?: string;
	dstLabel?: string;
};

export const TURN_CONTRACT_LABEL_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/;

/**
 * Title comparison key for binding a declared create outcome to the document
 * the model actually created: models decorate titles with emoji, case, and
 * punctuation that carry no identity ("📋 Planning & Tasks" is "Planning and
 * Tasks" is "planning-&-tasks").
 */
export function titleKey(value: string): string {
	return value
		.normalize('NFKC')
		.replace(/[^\p{L}\p{N}]/gu, '')
		.toLowerCase();
}

export type TurnContract = {
	version: 1;
	source: 'declared' | 'implicit' | 'combined';
	summary?: string;
	outcomes: TurnContractOutcome[];
};

/**
 * Serializes normalized contract state back into the exact provider-facing
 * declaration schema. Review prompts and typed reviewer corrections must use
 * this shape: showing the internal camelCase representation teaches a reviewer
 * to emit arguments that the advertised JSON schema rejects.
 */
export function serializeTurnContractForDeclaration(contract: TurnContract): JsonObject {
	return {
		...(contract.summary ? { summary: contract.summary } : {}),
		outcomes: contract.outcomes.map(
			(outcome): JsonObject => ({
				id: outcome.id,
				action: outcome.action,
				entity_kind: outcome.entityKind,
				...(outcome.description ? { description: outcome.description } : {}),
				target_ids: [...outcome.targetIds],
				required_fields: [...outcome.requiredFields],
				...(outcome.changes
					? {
							changes: outcome.changes.map((change) => ({
								field: change.field,
								value: change.value
							}))
						}
					: {}),
				minimum_successful_effects: outcome.minimumSuccessfulEffects,
				...(outcome.label ? { label: outcome.label } : {}),
				...(outcome.parentLabel ? { parent_label: outcome.parentLabel } : {}),
				...(outcome.srcLabel ? { src_label: outcome.srcLabel } : {}),
				...(outcome.dstLabel ? { dst_label: outcome.dstLabel } : {})
			})
		)
	};
}

export type TurnContractOutcomeResult = {
	id: string;
	fulfilled: boolean;
	matchedEffects: number;
	requiredEffects: number;
	missingTargetIds: string[];
	missingRequiredFields: string[];
	/** Set when a move outcome's `parentLabel` never bound to a created entity. */
	unboundParentLabel?: string;
};

export type TurnContractResolution = {
	status: 'fulfilled' | 'blocked' | 'unfulfilled' | 'failed';
	fulfilled: boolean;
	outcomes: TurnContractOutcomeResult[];
	contract: TurnContract | null;
};

export type FastChatPendingTurnContract = {
	version: 1;
	contract: TurnContract;
	contextType: string;
	projectId: string | null;
	originatingTurnRunId: string | null;
	createdAt: string;
	finishedReason: string | null;
};

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
	return value && typeof value === 'object' && !Array.isArray(value)
		? (value as UnknownRecord)
		: null;
}

function readString(value: unknown, maxLength = 240): string | undefined {
	if (typeof value !== 'string') return undefined;
	const trimmed = value.trim();
	return trimmed ? trimmed.slice(0, maxLength) : undefined;
}

function readStringArray(value: unknown, maxItems = 50): string[] | null {
	if (!Array.isArray(value) || value.length > maxItems) return null;
	const strings = value.map((item) => readString(item, 160));
	if (strings.some((item) => !item)) return null;
	return Array.from(new Set(strings as string[]));
}

function readClarificationCandidates(
	value: unknown
): Array<{ id?: string; label: string; kind?: string }> | null {
	if (value === undefined) return [];
	if (!Array.isArray(value) || value.length < 2 || value.length > 20) return null;
	const candidates: Array<{ id?: string; label: string; kind?: string }> = [];
	const seen = new Set<string>();
	for (const item of value) {
		const record = asRecord(item);
		const label = readString(record?.label, 200);
		if (!record || !label) return null;
		const id = readString(record.id, 160);
		const kind = readString(record.kind, 40);
		const key = `${id ?? ''}\u0000${label.toLowerCase()}\u0000${kind ?? ''}`;
		if (seen.has(key)) continue;
		seen.add(key);
		candidates.push({ ...(id ? { id } : {}), label, ...(kind ? { kind } : {}) });
	}
	return candidates.length >= 2 ? candidates : null;
}

function readPositiveInteger(value: unknown, fallback: number): number | null {
	if (value === undefined) return fallback;
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 100
		? value
		: null;
}

function normalizeAction(value: unknown): TurnContractAction | null {
	const normalized = readString(value, 32)?.toLowerCase();
	return TURN_CONTRACT_ACTIONS.includes(normalized as TurnContractAction)
		? (normalized as TurnContractAction)
		: null;
}

/**
 * Enum aliases for the kinds a contract may name. A table is a document
 * (type document.table, BuildOS Tables 2026-10-04): its writes land in the
 * ledger as document effects, so a declared `table` or `table_row` outcome is a
 * document outcome. Exact enum values only; no free text is interpreted.
 */
const ENTITY_KIND_ALIASES: Readonly<Record<string, TurnContractEntityKind>> = Object.freeze({
	table: 'document',
	table_row: 'document',
	row: 'document'
});

function normalizeEntityKind(value: unknown): TurnContractEntityKind | null {
	const normalized = readString(value, 40)?.toLowerCase();
	if (!normalized) return null;
	const singular = normalized.endsWith('s') ? normalized.slice(0, -1) : normalized;
	const aliased = ENTITY_KIND_ALIASES[singular];
	if (aliased) return aliased;
	return TURN_CONTRACT_ENTITY_KINDS.includes(singular as TurnContractEntityKind)
		? (singular as TurnContractEntityKind)
		: null;
}

function normalizeFieldName(value: string): string {
	const normalized = value
		.trim()
		.replace(/[A-Z]/g, (character) => `_${character.toLowerCase()}`)
		.toLowerCase();
	// Tree creation and movement use different transport names for the same
	// semantic placement dimensions. Contracts describe the durable property,
	// not whichever adapter happened to carry it.
	if (normalized === 'new_parent_id') return 'parent_id';
	if (normalized === 'new_parent_title' || normalized === 'parent_title') return 'parent_id';
	if (normalized === 'new_position') return 'position';
	return normalized;
}

const OUTCOME_FIELD_ALIASES: Readonly<
	Partial<Record<TurnContractEntityKind, Readonly<Record<string, string>>>>
> = Object.freeze({
	document: Object.freeze({ state: 'state_key' }),
	plan: Object.freeze({ state: 'state_key' }),
	milestone: Object.freeze({ state: 'state_key' }),
	risk: Object.freeze({ state: 'state_key' }),
	task: Object.freeze({ state: 'state_key', duration_minutes: 'props.duration_minutes' }),
	// Goal persistence and its provider tools use name/target_date. Models often
	// borrow title/due_at from task creates when one project-create contract
	// contains both entity kinds; these aliases are unambiguous for goals.
	goal: Object.freeze({ state: 'state_key', title: 'name', due_at: 'target_date' }),
	// A project's standard facets live in props.facets (the only place
	// create_onto_project and update_onto_project write them). Reviewers name
	// them bare (2026-09-24 Project Setup checklist); the write ledger records
	// them by path.
	project: Object.freeze({
		state: 'state_key',
		context: 'props.facets.context',
		scale: 'props.facets.scale',
		stage: 'props.facets.stage',
		facet_context: 'props.facets.context',
		facet_scale: 'props.facets.scale',
		facet_stage: 'props.facets.stage',
		'facets.context': 'props.facets.context',
		'facets.scale': 'props.facets.scale',
		'facets.stage': 'props.facets.stage',
		// The build-request flag (2026-11-29) lives in props beside the facets.
		build_request: 'props.build_request'
	})
});

function normalizeOutcomeFieldName(value: string, entityKind: TurnContractEntityKind): string {
	const normalized = normalizeFieldName(value);
	return OUTCOME_FIELD_ALIASES[entityKind]?.[normalized] ?? normalized;
}

function normalizeOutcomeChanges(
	changes: readonly TurnContractChange[],
	entityKind: TurnContractEntityKind
): TurnContractChange[] {
	const valuesByField = new Map<string, string>();
	for (const change of changes) {
		valuesByField.set(normalizeOutcomeFieldName(change.field, entityKind), change.value);
	}
	return Array.from(valuesByField, ([field, value]) => ({ field, value }));
}

const MAX_CHANGES_PER_OUTCOME = 20;

function readLabel(value: unknown): string | undefined {
	if (typeof value !== 'string') return undefined;
	const normalized = value.trim().toLowerCase();
	return normalized ? normalized : undefined;
}

/**
 * A change value is a short scalar the fulfilment check compares by exact
 * equality. The declaration schema caps it at this length.
 */
export const MAX_TURN_CONTRACT_CHANGE_VALUE_CHARS = 160;

/**
 * Fields whose values are prose rather than scalars. A contract can require
 * that such a field be written, but it cannot carry the text: the schema caps a
 * change value at 160 characters and fulfilment compares change values by exact
 * equality, so a document body or description declared as a change is either
 * truncated by the model at the cap (the 2026-09-04 production retest recorded
 * `Clear scope,|||||` and `$10,000##2` from the reviewer) or can never match
 * what the write tool actually stored. Such declarations are demoted to
 * required_fields postconditions: the field must be written, and the exact text
 * is supplied to the write tool at execution.
 */
export const TURN_CONTRACT_PROSE_FIELDS: ReadonlySet<string> = new Set([
	'content',
	'body',
	'body_markdown',
	'markdown',
	'text',
	'description',
	'notes',
	'summary',
	'merge_instructions'
]);

function readChangeValue(value: unknown): string | undefined {
	if (typeof value === 'string') {
		const trimmed = value.trim();
		return trimmed ? trimmed : undefined;
	}
	if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
		return String(value);
	}
	return undefined;
}

export function isProseTurnContractChange(field: string, value: string): boolean {
	return (
		TURN_CONTRACT_PROSE_FIELDS.has(field) ||
		value.length >= MAX_TURN_CONTRACT_CHANGE_VALUE_CHARS
	);
}

type ParsedChanges = {
	changes: TurnContractChange[];
	/** Prose fields declared as changes, kept only as required_fields postconditions. */
	postconditions: string[];
};

/**
 * Returns the declared changes, `[]` when none were declared, or `null` when
 * any entry is malformed. Like target_ids, a malformed entry rejects the whole
 * outcome rather than silently weakening it. Repeated fields keep the last value.
 * Prose fields (see TURN_CONTRACT_PROSE_FIELDS) and values at or over the
 * schema cap are returned as postconditions rather than truncated.
 */
function readChanges(value: unknown): ParsedChanges | null {
	if (value === undefined) return { changes: [], postconditions: [] };
	if (!Array.isArray(value) || value.length > MAX_CHANGES_PER_OUTCOME) return null;
	const valuesByField = new Map<string, string>();
	const postconditions = new Set<string>();
	for (const item of value) {
		const record = asRecord(item);
		if (!record) return null;
		const rawField = readString(record.field, 80);
		const changeValue = readChangeValue(record.value);
		if (!rawField || changeValue === undefined) return null;
		const field = normalizeFieldName(rawField);
		if (!field) return null;
		if (isProseTurnContractChange(field, changeValue)) {
			valuesByField.delete(field);
			postconditions.add(field);
			continue;
		}
		postconditions.delete(field);
		valuesByField.set(field, changeValue);
	}
	return {
		changes: Array.from(valuesByField, ([field, changeValue]) => ({
			field,
			value: changeValue
		})),
		postconditions: Array.from(postconditions)
	};
}

/**
 * Collects why an outcome was rejected so the bounded validation-repair loop can
 * name the exact property instead of restating every rule. The 2026-08-20
 * `task-multi-update` failure exhausted repair because a single catch-all
 * sentence never told the model which of four candidate causes actually fired.
 */
type TurnContractIssueSink = { push(issue: string): void } | undefined;

/**
 * Collects what normalization silently discarded (a label the declared action
 * cannot consume, a scope id in required_fields). A note never rejects the
 * outcome; it rides the declared result so the model sees what was kept, and
 * joins the rejection issues when a later check still fails the contract.
 */
type TurnContractNoteSink = TurnContractIssueSink;

/**
 * Echoes a rejected value back to the model so it can see what it sent, bounded
 * because the value is model-controlled and the message travels into the repair
 * prompt, `chat_tool_executions.error_message`, and the activity log. Every
 * other reader in this file bounds its input; an error path must too.
 */
const MAX_ECHOED_VALUE_CHARS = 80;
const MAX_REPORTED_CONTRACT_ISSUES = 5;

function echoRejectedValue(value: unknown): string {
	let rendered: string;
	try {
		rendered = JSON.stringify(value ?? null) ?? 'null';
	} catch {
		// Cyclic or otherwise unserializable input still has to produce a message.
		return '[unserializable]';
	}
	return rendered.length > MAX_ECHOED_VALUE_CHARS
		? `${rendered.slice(0, MAX_ECHOED_VALUE_CHARS)}… (${rendered.length} chars)`
		: rendered;
}

function rejectOutcome(issues: TurnContractIssueSink, index: number, reason: string): null {
	issues?.push(`Outcome ${index + 1}: ${reason}`);
	return null;
}

function noteOutcome(notes: TurnContractNoteSink, index: number, note: string): void {
	notes?.push(`Outcome ${index + 1}: ${note}`);
}

/** A symbolic field the model actually filled in: null and blank mean "unused". */
function declaresLabelField(record: UnknownRecord, ...names: string[]): boolean {
	return names.some((name) => {
		const value = record[name];
		return (
			value !== undefined && value !== null && !(typeof value === 'string' && !value.trim())
		);
	});
}

/**
 * A relationship has two writes: link and unlink. A checklist that calls making
 * one "create" or "set" (seen live 2026-12-15: three `set` dependency outcomes
 * on a turn that saved all three links, which then closed as unfinished) means
 * link, and one that calls removing it "delete" means unlink. Exact enum values
 * on a structured field; no free text is interpreted.
 */
const RELATIONSHIP_ACTION_ALIASES: Readonly<
	Partial<Record<TurnContractAction, TurnContractAction>>
> = Object.freeze({ create: 'link', set: 'link', delete: 'unlink' });

/** Project membership is execution scope, never a changed field (see normalizeOutcome). */
const SCOPE_FIELD = 'project_id';

function normalizeOutcome(
	value: unknown,
	index: number,
	issues?: TurnContractIssueSink,
	notes?: TurnContractNoteSink
): TurnContractOutcome | null {
	const record = asRecord(value);
	if (!record) {
		return rejectOutcome(issues, index, 'must be a JSON object.');
	}
	const declaredAction = normalizeAction(record.action);
	const entityKind = normalizeEntityKind(record.entity_kind ?? record.entityKind);
	const action =
		entityKind === 'relationship' && declaredAction
			? (RELATIONSHIP_ACTION_ALIASES[declaredAction] ?? declaredAction)
			: declaredAction;
	if (action !== declaredAction) {
		noteOutcome(
			notes,
			index,
			`action ${declaredAction} on a relationship was read as ${action}: a relationship is only ever linked or unlinked.`
		);
	}
	if (!action) {
		return rejectOutcome(
			issues,
			index,
			`action ${echoRejectedValue(record.action)} is not supported. Use one of: ${TURN_CONTRACT_ACTIONS.join(', ')}.`
		);
	}
	if (!entityKind) {
		return rejectOutcome(
			issues,
			index,
			`entity_kind ${echoRejectedValue(record.entity_kind ?? record.entityKind)} is not supported. Use one of: ${TURN_CONTRACT_ENTITY_KINDS.join(', ')}.`
		);
	}
	const rawTargetIds = record.target_ids ?? record.targetIds;
	const rawRequiredFields = record.required_fields ?? record.requiredFields;
	const parsedTargetIds = readStringArray(rawTargetIds ?? []);
	const parsedRequiredFields = readStringArray(rawRequiredFields ?? [], 30);
	const parsedChanges = readChanges(record.changes);
	if (!parsedTargetIds) {
		return rejectOutcome(
			issues,
			index,
			'target_ids must be an array of at most 50 non-empty id strings.'
		);
	}
	if (!parsedRequiredFields) {
		return rejectOutcome(
			issues,
			index,
			'required_fields must be an array of at most 30 non-empty field-name strings.'
		);
	}
	if (!parsedChanges) {
		return rejectOutcome(
			issues,
			index,
			`changes must be an array of at most ${MAX_CHANGES_PER_OUTCOME} objects, each with a non-empty "field" and a string, number, boolean, or null "value".`
		);
	}
	const declaredChanges = normalizeOutcomeChanges(parsedChanges.changes, entityKind);
	// A create has no durable entity id until after it executes. Models sometimes
	// put the containing project id in target_ids, but target_ids means existing
	// entity ids and would make both pre-execution authorization and completion
	// impossible. Exact parent/project scope remains protected by the independently
	// reviewed mutation batch.
	const targetIds = action === 'create' ? [] : parsedTargetIds;
	// The same models put that project id in required_fields or changes, but no
	// write tool reports project_id as a changed field, so the outcome could never
	// be fulfilled and the worker rejected it instead (3 of 10 production
	// rejections, AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08 F07). Scope is dropped the
	// way target_ids is dropped on a create; membership stays protected by the
	// reviewed mutation batch.
	const changes = declaredChanges.filter((change) => change.field !== SCOPE_FIELD);
	// A declared change is a postcondition: the field must actually be written on
	// each counted target, so it joins required_fields for fulfillment. Prose
	// changes join only as postconditions (their text is not a contract value).
	const declaredRequiredFields = Array.from(
		new Set([
			...parsedRequiredFields.map((field) => normalizeOutcomeFieldName(field, entityKind)),
			...parsedChanges.postconditions.map((field) =>
				normalizeOutcomeFieldName(field, entityKind)
			),
			...declaredChanges.map((change) => change.field)
		])
	);
	const requiredFields = declaredRequiredFields.filter((field) => field !== SCOPE_FIELD);
	if (requiredFields.length !== declaredRequiredFields.length) {
		noteOutcome(
			notes,
			index,
			`${SCOPE_FIELD} was dropped from required_fields and changes: project membership is execution scope, not a changed field.`
		);
	}
	const minimumSuccessfulEffects = readPositiveInteger(
		record.minimum_successful_effects ?? record.minimumSuccessfulEffects,
		Math.max(1, targetIds.length)
	);
	if (minimumSuccessfulEffects === null) {
		return rejectOutcome(
			issues,
			index,
			`minimum_successful_effects ${echoRejectedValue(record.minimum_successful_effects ?? record.minimumSuccessfulEffects)} must be a whole number from 1 to 100.`
		);
	}
	if (targetIds.length > 0 && minimumSuccessfulEffects > targetIds.length) {
		return rejectOutcome(
			issues,
			index,
			`minimum_successful_effects is ${minimumSuccessfulEffects} but target_ids lists only ${targetIds.length} ${targetIds.length === 1 ? 'target' : 'targets'}. ` +
				'An effect is one target that changed, not one field changed on a target: setting several fields on a single target is still one effect. ' +
				`Either set minimum_successful_effects to at most ${targetIds.length}, or list every target this outcome must change in target_ids.`
		);
	}
	// Symbolic references. A label the declared action can never consume (label
	// off a create, parent_label off a move/organize, endpoint labels off a
	// relationship link) is a decoration with no user semantics: drop it with a
	// note rather than reject the outcome, as reviewer corrections already are
	// (AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08 F06). A labelled create names
	// exactly one entity, so it must be a single-effect outcome whose title is
	// declared (the binding key); a create that is not gets its label dropped too.
	const linksRelationship = action === 'link' && entityKind === 'relationship';
	const movesEntity = action === 'move' || action === 'organize';
	let label = action === 'create' ? readLabel(record.label) : undefined;
	if (action !== 'create' && declaresLabelField(record, 'label')) {
		noteOutcome(notes, index, 'label was dropped: it is only meaningful on a create outcome.');
	}
	const parentLabel = movesEntity
		? readLabel(record.parent_label ?? record.parentLabel)
		: undefined;
	if (!movesEntity && declaresLabelField(record, 'parent_label', 'parentLabel')) {
		noteOutcome(
			notes,
			index,
			'parent_label was dropped: it is only meaningful on a move or organize outcome.'
		);
	}
	const srcLabel = linksRelationship ? readLabel(record.src_label ?? record.srcLabel) : undefined;
	const dstLabel = linksRelationship ? readLabel(record.dst_label ?? record.dstLabel) : undefined;
	if (
		!linksRelationship &&
		declaresLabelField(record, 'src_label', 'srcLabel', 'dst_label', 'dstLabel')
	) {
		noteOutcome(
			notes,
			index,
			'src_label and dst_label were dropped: they are only meaningful on a relationship link outcome.'
		);
	}
	for (const [field, endpointLabel] of [
		['src', srcLabel],
		['dst', dstLabel]
	] as const) {
		if (!linksRelationship) break;
		if (
			declaresLabelField(record, `${field}_label`, `${field}Label`) &&
			(!endpointLabel || !TURN_CONTRACT_LABEL_PATTERN.test(endpointLabel))
		) {
			return rejectOutcome(issues, index, `${field}_label must be a valid create label.`);
		}
		if (endpointLabel && (minimumSuccessfulEffects !== 1 || targetIds.length > 0)) {
			return rejectOutcome(
				issues,
				index,
				'Endpoint labels require one relationship link outcome with minimum_successful_effects=1 and no target_ids.'
			);
		}
		if (endpointLabel && changes.some((change) => change.field === `${field}_id`)) {
			return rejectOutcome(
				issues,
				index,
				`Use either ${field}_label or a ${field}_id change, not both.`
			);
		}
	}
	if (srcLabel || dstLabel) {
		for (const field of ['src', 'dst']) {
			if (
				!(field === 'src' ? srcLabel : dstLabel) &&
				!changes.some((change) => change.field === `${field}_id`)
			) {
				return rejectOutcome(
					issues,
					index,
					`Declare ${field}_label or the existing ${field}_id change.`
				);
			}
		}
		if (!changes.some((change) => change.field === 'rel'))
			return rejectOutcome(issues, index, 'A labelled link must declare its rel change.');
		if (srcLabel && srcLabel === dstLabel)
			return rejectOutcome(issues, index, 'A relationship cannot link a label to itself.');
	}
	if (action === 'create' && declaresLabelField(record, 'label') && !label) {
		return rejectOutcome(issues, index, 'label must be a non-empty string.');
	}
	if (label !== undefined) {
		if (!TURN_CONTRACT_LABEL_PATTERN.test(label)) {
			return rejectOutcome(
				issues,
				index,
				`label ${JSON.stringify(label)} must match ${TURN_CONTRACT_LABEL_PATTERN.source} (lowercase letters, digits, "_" or "-", at most 40 characters).`
			);
		}
		const titleField = normalizeOutcomeFieldName('title', entityKind);
		if (minimumSuccessfulEffects !== 1) {
			noteOutcome(
				notes,
				index,
				`label ${JSON.stringify(label)} was dropped: a labelled create names exactly one entity, but minimum_successful_effects is ${minimumSuccessfulEffects}. Split into one labelled create outcome per entity if a later outcome must reference it.`
			);
			label = undefined;
		} else if (entityKind === 'project') {
			// A project label is unreferenceable: endpoint labels must name a
			// non-project create and parent_label binds a document parent, so
			// nothing in a contract can consume it. It is a decoration, and the
			// generic title note below was actively harmful here — a project
			// outcome may not carry changes at all (the shell validator requires
			// them empty because create_onto_project's own arguments carry the
			// values), so the note told the model to do the one thing that
			// guarantees rejection. Cases 1 and 2 of the 2026-09-10 browser
			// rerun oscillated between the two rules until the repair budget ran
			// out and no project was ever created.
			noteOutcome(
				notes,
				index,
				`label ${JSON.stringify(label)} was dropped: a project outcome's label cannot be referenced by another outcome, and a project outcome carries no changes. Create the project first, then create its records with their own creation tools using the returned project id.`
			);
			label = undefined;
		} else if (!changes.some((change) => change.field === titleField)) {
			noteOutcome(
				notes,
				index,
				`label ${JSON.stringify(label)} was dropped: a labelled create must declare its ${titleField} in changes, e.g. [{"field":"${titleField}","value":"Meeting notes"}]; the name is how the created entity is bound to the label.`
			);
			label = undefined;
		}
	}
	if (parentLabel !== undefined && !TURN_CONTRACT_LABEL_PATTERN.test(parentLabel)) {
		return rejectOutcome(
			issues,
			index,
			`parent_label ${JSON.stringify(parentLabel)} must match ${TURN_CONTRACT_LABEL_PATTERN.source}.`
		);
	}
	return {
		id: readString(record.id, 80) ?? `outcome_${index + 1}`,
		action,
		entityKind,
		...(readString(record.description, 240)
			? { description: readString(record.description, 240) }
			: {}),
		targetIds,
		requiredFields:
			parentLabel !== undefined && !requiredFields.includes('parent_id')
				? [...requiredFields, 'parent_id']
				: requiredFields,
		...(changes.length > 0 ? { changes } : {}),
		minimumSuccessfulEffects,
		...(label !== undefined ? { label } : {}),
		...(parentLabel !== undefined ? { parentLabel } : {}),
		...(srcLabel ? { srcLabel } : {}),
		...(dstLabel ? { dstLabel } : {})
	};
}

/**
 * Contract-level consistency for symbolic references. Per-outcome checks run
 * first; these need the whole outcome set.
 */
function describeContractReferenceIssues(outcomes: TurnContractOutcome[]): string[] {
	const issues: string[] = [];
	const labelOwners = new Map<string, TurnContractOutcome>();
	outcomes.forEach((outcome, index) => {
		if (!outcome.label) return;
		if (labelOwners.has(outcome.label)) {
			issues.push(
				`Outcome ${index + 1}: label ${JSON.stringify(outcome.label)} is already used by another outcome; labels must be unique within the contract.`
			);
			return;
		}
		labelOwners.set(outcome.label, outcome);
	});
	const destinationByDocument = new Map<string, string>();
	outcomes.forEach((outcome, index) => {
		for (const [endpoint, label] of [
			['src', outcome.srcLabel],
			['dst', outcome.dstLabel]
		] as const) {
			if (!label) continue;
			const owner = labelOwners.get(label);
			const kind = outcome.changes?.find(
				(change) => change.field === `${endpoint}_kind`
			)?.value;
			if (!owner || owner.entityKind === 'project' || (kind && kind !== owner.entityKind)) {
				issues.push(
					`Outcome ${index + 1}: ${endpoint}_label must reference a non-project create outcome of the declared endpoint kind.`
				);
			}
		}
		if (!outcome.parentLabel) return;
		const owner = labelOwners.get(outcome.parentLabel);
		if (!owner) {
			issues.push(
				`Outcome ${index + 1}: parent_label ${JSON.stringify(outcome.parentLabel)} does not match the label of any create outcome in this contract. Declare the parent as a create outcome with that label and a title change, or move into an existing parent id instead.`
			);
			return;
		}
		if (owner.entityKind !== outcome.entityKind && owner.entityKind !== 'entity') {
			issues.push(
				`Outcome ${index + 1}: parent_label ${JSON.stringify(outcome.parentLabel)} refers to a ${owner.entityKind} create outcome, but this outcome moves ${outcome.entityKind} entities.`
			);
		}
		for (const targetId of outcome.targetIds) {
			const existing = destinationByDocument.get(targetId);
			if (existing !== undefined && existing !== outcome.parentLabel) {
				issues.push(
					`Outcome ${index + 1}: target ${targetId} is also moved to parent_label ${JSON.stringify(existing)} by another outcome; a document has one destination.`
				);
			}
			destinationByDocument.set(targetId, outcome.parentLabel);
		}
	});
	return issues;
}

export function parseDeclaredTurnContract(
	value: unknown,
	issues?: TurnContractIssueSink,
	notes?: TurnContractNoteSink
): TurnContract | null {
	const record = asRecord(value);
	if (!record) {
		issues?.push('The turn contract must be a JSON object with an "outcomes" array.');
		return null;
	}
	const rawOutcomes = Array.isArray(record.outcomes) ? record.outcomes : [];
	if (rawOutcomes.length < 1 || rawOutcomes.length > 20) {
		issues?.push(
			`outcomes must be an array of 1 to 20 outcomes; received ${Array.isArray(record.outcomes) ? rawOutcomes.length : echoRejectedValue(record.outcomes)}.`
		);
		return null;
	}
	const outcomes = rawOutcomes
		.map((outcome, index) => normalizeOutcome(outcome, index, issues, notes))
		.filter((outcome): outcome is TurnContractOutcome => Boolean(outcome));
	if (outcomes.length !== rawOutcomes.length) return null;
	const referenceIssues = describeContractReferenceIssues(outcomes);
	if (referenceIssues.length > 0) {
		for (const issue of referenceIssues) issues?.push(issue);
		return null;
	}
	const summary = readString(record.summary, 300);
	return {
		version: 1,
		source: 'declared',
		...(summary ? { summary } : {}),
		outcomes
	};
}

/**
 * Returns one human-readable issue per rejected outcome, or `[]` when the
 * contract parses. Used by pre-execution validation so a repair round tells the
 * model which property to change rather than repeating the whole rule set.
 */
export function describeDeclaredTurnContractIssues(value: unknown): string[] {
	const rejections: string[] = [];
	const notes: string[] = [];
	if (parseDeclaredTurnContract(value, rejections, notes)) return [];
	if (rejections.length === 0) {
		return [
			'Every outcome must use a supported action and entity kind, valid target/field arrays, and minimum_successful_effects from 1 to 100.'
		];
	}
	// A contract may declare up to 20 outcomes and every one of them can be
	// wrong. Repairing the first few is what unblocks the turn, and the whole
	// list travels into the repair prompt, so cap what is echoed rather than
	// spending the next pass's budget restating the same mistake 20 times.
	// A dropped label can be why a later reference dangles, so the notes ride
	// along after the rejections in whatever room the cap leaves.
	if (rejections.length <= MAX_REPORTED_CONTRACT_ISSUES) {
		return [...rejections, ...notes.slice(0, MAX_REPORTED_CONTRACT_ISSUES - rejections.length)];
	}
	const remaining = rejections.length - MAX_REPORTED_CONTRACT_ISSUES;
	return [
		...rejections.slice(0, MAX_REPORTED_CONTRACT_ISSUES),
		`${remaining} further outcome${remaining === 1 ? '' : 's'} were rejected for similar reasons; fix these first.`
	];
}

export function readFastChatPendingTurnContract(
	value: unknown
): FastChatPendingTurnContract | null {
	const record = asRecord(value);
	if (!record || record.version !== 1) return null;
	const contract = parseDeclaredTurnContract(record.contract);
	const contextType = readString(record.contextType ?? record.context_type, 60);
	const createdAt = readString(record.createdAt ?? record.created_at, 80);
	if (!contract || !contextType || !createdAt || !Number.isFinite(Date.parse(createdAt))) {
		return null;
	}
	return {
		version: 1,
		contract,
		contextType,
		projectId: readString(record.projectId ?? record.project_id, 160) ?? null,
		originatingTurnRunId:
			readString(record.originatingTurnRunId ?? record.originating_turn_run_id, 160) ?? null,
		createdAt,
		finishedReason: readString(record.finishedReason ?? record.finished_reason, 100) ?? null
	};
}

export function buildFastChatPendingTurnContract(params: {
	resolution: TurnContractResolution;
	contextType: string;
	projectId?: string | null;
	turnRunId?: string | null;
	finishedReason?: string | null;
	now?: Date;
}): FastChatPendingTurnContract | null {
	if (!params.resolution.contract || params.resolution.fulfilled) return null;
	const unfinished = params.resolution.contract.outcomes.filter(
		(_outcome, index) => params.resolution.outcomes[index]?.fulfilled !== true
	);
	if (unfinished.length === 0) return null;
	// A fulfilled labelled create drops out of the pending contract, which would
	// leave its dependents with a dangling parent_label that a strict re-parse
	// rejects. Those moves keep the plain parent_id postcondition instead.
	const remainingLabels = new Set(
		unfinished
			.map((outcome) => outcome.label)
			.filter((label): label is string => Boolean(label))
	);
	const unfinishedOutcomes = unfinished.map((outcome) => {
		if (!outcome.parentLabel || remainingLabels.has(outcome.parentLabel)) return outcome;
		const { parentLabel: _dropped, ...rest } = outcome;
		return {
			...rest,
			requiredFields: rest.requiredFields.includes('parent_id')
				? rest.requiredFields
				: [...rest.requiredFields, 'parent_id']
		};
	});
	return {
		version: 1,
		contract: {
			...params.resolution.contract,
			source: 'declared',
			outcomes: unfinishedOutcomes
		},
		contextType: params.contextType,
		projectId: params.projectId ?? null,
		originatingTurnRunId: params.turnRunId ?? null,
		createdAt: (params.now ?? new Date()).toISOString(),
		finishedReason: params.finishedReason ?? null
	};
}

const PENDING_TURN_CONTRACT_MESSAGE_OPEN_TAG = '<pending_turn_contract>';

export function buildPendingTurnContractSystemMessage(
	pending: FastChatPendingTurnContract | null | undefined
): string | null {
	if (!pending) return null;
	return [
		PENDING_TURN_CONTRACT_MESSAGE_OPEN_TAG,
		'The prior turn ended before these user-commissioned durable outcomes were fulfilled.',
		JSON.stringify(pending.contract),
		'Follow the current user request. For still-commissioned unfinished outcomes, propose concrete mutation tool calls on the ordinary surface; the worker handles review. When the current user message drops or supersedes these outcomes, call cancel_turn_contract with the reason and do not perform them; otherwise this note returns on every later turn. Report completion only from durable write receipts.',
		'</pending_turn_contract>'
	].join('\n');
}

/**
 * Whether a history message is the pending-commission note above. Hosts mount
 * `cancel_turn_contract` only on turns that carry it. Matches the note's own
 * opening tag (a structured marker this module writes), never message prose.
 */
export function isPendingTurnContractSystemMessage(content: string): boolean {
	return content.startsWith(PENDING_TURN_CONTRACT_MESSAGE_OPEN_TAG);
}

export function isPendingTurnContractInScope(
	pending: FastChatPendingTurnContract | null | undefined,
	contextType: string,
	projectId: string | null
): pending is FastChatPendingTurnContract {
	return Boolean(
		pending && pending.contextType === contextType && pending.projectId === projectId
	);
}

/**
 * Whether the contract commissions a new project. Project creation is shell
 * first: the project must exist before any child record can reference its id,
 * so hosts route such contracts through the narrow create_onto_project
 * carve-out regardless of which surface declared them.
 */
export function turnContractCreatesProject(contract: TurnContract | null | undefined): boolean {
	return Boolean(
		contract?.outcomes.some(
			(outcome) => outcome.action === 'create' && outcome.entityKind === 'project'
		)
	);
}

export function extractDeclaredTurnContract(toolCall: ChatToolCall): TurnContract | null {
	if (toolCall.function?.name !== DECLARE_TURN_CONTRACT_TOOL_NAME) return null;
	const { args } = parseToolArguments(toolCall.function.arguments);
	return parseDeclaredTurnContract(args);
}

function standardControlFailure(error: string): AgenticChatStandardControlExecutionV1 {
	return { success: false, result: null, error, requiresUserAction: false };
}

/**
 * Executes the deterministic semantics shared by every host for the four
 * standard turn-control tools. Provider call ids, persistence, decision
 * authorship, deadlines, and error classification remain host concerns.
 */
export function executeAgenticChatStandardControlToolV1(input: {
	toolName: AgenticChatStandardControlToolNameV1;
	arguments: unknown;
}): AgenticChatStandardControlExecutionV1 {
	const { args, error } = parseToolArguments(input.arguments);

	switch (input.toolName) {
		case DECLARE_TURN_CONTRACT_TOOL_NAME: {
			const notes: string[] = [];
			const contract = error ? null : parseDeclaredTurnContract(args, undefined, notes);
			if (!contract) {
				return standardControlFailure(
					'Turn contract validation failed: provide at least one outcome with a supported action and entity_kind.'
				);
			}
			return {
				success: true,
				result: {
					status: 'declared',
					contract,
					...(notes.length > 0 ? { normalization_notes: notes } : {}),
					instruction:
						'Continue this turn until every declared outcome is backed by successful durable effects, or explain the concrete blocker.'
				},
				requiresUserAction: false
			};
		}
		case DECLARE_READ_ONLY_TURN_TOOL_NAME: {
			const reason = readString(args.reason, 240);
			if (error || !reason) {
				return standardControlFailure(
					'Read-only turn declaration failed: explain why the current request commissions no durable data change.'
				);
			}
			return {
				success: true,
				result: {
					status: 'read_only_declared',
					reason,
					instruction:
						'Continue with reads or answer from evidence; do not claim a durable mutation.'
				},
				requiresUserAction: false
			};
		}
		case REQUEST_TURN_CLARIFICATION_TOOL_NAME: {
			const reason = readString(args.reason, 240);
			const question = readString(args.question, 500);
			const candidates = readClarificationCandidates(args.candidates);
			if (error || !reason || !question || !candidates) {
				return standardControlFailure(
					'Turn clarification failed: provide the unresolved semantic choice (reason), a concise user-facing question, and, when candidates are supplied, at least two of them each with a label.'
				);
			}
			// The candidates are rendered to the user as a list beneath the
			// question (the host's clarification render guarantees every label
			// reaches the user), so the question is not required to repeat them.
			// Requiring verbatim labels in the question failed four live
			// clarifications in the 2026-09-04 retest, one of them fatally.
			return {
				success: true,
				result: {
					status: 'clarification_required',
					reason,
					question,
					...(candidates.length > 0 ? { candidates } : {}),
					requires_user_action: true,
					instruction:
						'Ask the question and wait for the user. Do not perform a durable mutation in this turn.'
				},
				requiresUserAction: true
			};
		}
		case CANCEL_TURN_CONTRACT_TOOL_NAME: {
			const reason = readString(args.reason, 240);
			if (error || !reason) {
				return standardControlFailure(
					'Turn contract cancellation failed: provide a concise reason grounded in the current user message.'
				);
			}
			return {
				success: true,
				result: {
					status: 'cancelled',
					reason,
					instruction: 'Do not execute the cancelled durable outcomes.'
				},
				requiresUserAction: false
			};
		}
	}
}

function standardControlChatToolResult(
	toolCallId: string,
	execution: AgenticChatStandardControlExecutionV1
): ChatToolResult {
	if (!execution.success) {
		return {
			tool_call_id: toolCallId,
			success: false,
			result: null,
			error: execution.error
		};
	}
	return {
		tool_call_id: toolCallId,
		success: true,
		result: execution.result,
		...(execution.requiresUserAction ? { requires_user_action: true } : {})
	};
}

export function executeDeclareTurnContract(toolCall: ChatToolCall): ChatToolResult {
	if (toolCall.function?.name !== DECLARE_TURN_CONTRACT_TOOL_NAME) {
		return {
			tool_call_id: toolCall.id,
			success: false,
			result: null,
			error: 'Turn contract validation failed: provide at least one outcome with a supported action and entity_kind.'
		};
	}
	return standardControlChatToolResult(
		toolCall.id,
		executeAgenticChatStandardControlToolV1({
			toolName: DECLARE_TURN_CONTRACT_TOOL_NAME,
			arguments: toolCall.function.arguments
		})
	);
}

export function isDeclareReadOnlyTurnCall(toolCall: ChatToolCall): boolean {
	return toolCall.function?.name === DECLARE_READ_ONLY_TURN_TOOL_NAME;
}

export function executeDeclareReadOnlyTurn(toolCall: ChatToolCall): ChatToolResult {
	if (!isDeclareReadOnlyTurnCall(toolCall)) {
		return {
			tool_call_id: toolCall.id,
			success: false,
			result: null,
			error: 'Read-only turn declaration failed: wrong control tool.'
		};
	}
	return standardControlChatToolResult(
		toolCall.id,
		executeAgenticChatStandardControlToolV1({
			toolName: DECLARE_READ_ONLY_TURN_TOOL_NAME,
			arguments: toolCall.function.arguments
		})
	);
}

export function isRequestTurnClarificationCall(toolCall: ChatToolCall): boolean {
	return toolCall.function?.name === REQUEST_TURN_CLARIFICATION_TOOL_NAME;
}

export function executeRequestTurnClarification(toolCall: ChatToolCall): ChatToolResult {
	if (!isRequestTurnClarificationCall(toolCall)) {
		return {
			tool_call_id: toolCall.id,
			success: false,
			result: null,
			error: 'Turn clarification failed: wrong control tool.'
		};
	}
	return standardControlChatToolResult(
		toolCall.id,
		executeAgenticChatStandardControlToolV1({
			toolName: REQUEST_TURN_CLARIFICATION_TOOL_NAME,
			arguments: toolCall.function.arguments
		})
	);
}

export function isCancelTurnContractCall(toolCall: ChatToolCall): boolean {
	return toolCall.function?.name === CANCEL_TURN_CONTRACT_TOOL_NAME;
}

export function executeCancelTurnContract(toolCall: ChatToolCall): ChatToolResult {
	if (!isCancelTurnContractCall(toolCall)) {
		return {
			tool_call_id: toolCall.id,
			success: false,
			result: null,
			error: 'Turn contract cancellation failed: wrong control tool.'
		};
	}
	return standardControlChatToolResult(
		toolCall.id,
		executeAgenticChatStandardControlToolV1({
			toolName: CANCEL_TURN_CONTRACT_TOOL_NAME,
			arguments: toolCall.function.arguments
		})
	);
}

function uniqueOutcomes(outcomes: TurnContractOutcome[]): TurnContractOutcome[] {
	const seen = new Set<string>();
	return outcomes.filter((outcome) => {
		const key = JSON.stringify([
			outcome.action,
			outcome.entityKind,
			[...outcome.targetIds].sort(),
			[...outcome.requiredFields].sort(),
			(outcome.changes ?? [])
				.map((change) => [change.field, change.value])
				.sort(([left], [right]) => (left ?? '').localeCompare(right ?? '')),
			outcome.minimumSuccessfulEffects,
			outcome.label ?? null,
			outcome.parentLabel ?? null,
			outcome.srcLabel ?? null,
			outcome.dstLabel ?? null
		]);
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

export function mergeTurnContracts(
	current: TurnContract | null | undefined,
	next: TurnContract | null | undefined
): TurnContract | null {
	if (!current) return next ?? null;
	if (!next) return current;
	return {
		version: 1,
		source: current.source === next.source ? current.source : 'combined',
		...(current.summary || next.summary
			? { summary: [current.summary, next.summary].filter(Boolean).join('; ').slice(0, 300) }
			: {}),
		outcomes: uniqueOutcomes([...current.outcomes, ...next.outcomes])
	};
}

function implicitOutcomeFromLedgerEntry(
	entry: WriteLedgerEntry,
	index: number
): TurnContractOutcome | null {
	if (!entry.action || !entry.entityKind) return null;
	const action = normalizeAction(entry.action);
	const entityKind = normalizeEntityKind(entry.entityKind);
	if (!action || !entityKind) return null;
	// A relationship is identified by both endpoints and its relation. Without
	// these values distinct failed links collapse into one wildcard outcome,
	// and an unrelated successful link can incorrectly satisfy that outcome.
	const relationshipChanges =
		entityKind === 'relationship'
			? Object.entries(entry.changedValues ?? {})
					.filter(([field]) =>
						[
							'src_id',
							'dst_id',
							'rel',
							'src_kind',
							'dst_kind',
							'src_label',
							'dst_label'
						].includes(field)
					)
					.map(([field, value]) => ({ field, value }))
			: [];
	return {
		id: `implicit_${index + 1}`,
		...(relationshipChanges.length ? { changes: relationshipChanges } : {}),
		action,
		entityKind,
		targetIds: action !== 'create' && entry.entityId ? [entry.entityId] : [],
		requiredFields: entry.changedFields ?? [],
		minimumSuccessfulEffects: 1
	};
}

export function deriveImplicitTurnContract(
	toolExecutions: FastToolExecution[] | null | undefined
): TurnContract | null {
	const writes = (toolExecutions ?? []).filter(isWriteLedgerToolExecution);
	if (writes.length === 0) return null;
	const outcomes = buildWriteLedger(writes)
		.map(implicitOutcomeFromLedgerEntry)
		.filter((outcome): outcome is TurnContractOutcome => Boolean(outcome));
	if (outcomes.length === 0) return null;
	return { version: 1, source: 'implicit', outcomes: uniqueOutcomes(outcomes) };
}

export function extractDeclaredTurnContractFromExecutions(
	toolExecutions: FastToolExecution[] | null | undefined
): TurnContract | null {
	let contract: TurnContract | null = null;
	for (const execution of toolExecutions ?? []) {
		if (!execution.result.success) continue;
		contract = mergeTurnContracts(contract, extractDeclaredTurnContract(execution.toolCall));
	}
	return contract;
}

export function resolveTurnContractFromExecutions(
	toolExecutions: FastToolExecution[] | null | undefined,
	initialContract: TurnContract | null = null
): TurnContract | null {
	const executions = toolExecutions ?? [];
	let contract = initialContract;
	let lastCancellationIndex = -1;
	for (let index = 0; index < executions.length; index += 1) {
		const execution = executions[index];
		if (!execution?.result.success) continue;
		if (
			isCancelTurnContractCall(execution.toolCall) ||
			isRequestTurnClarificationCall(execution.toolCall)
		) {
			contract = null;
			lastCancellationIndex = index;
			continue;
		}
		contract = mergeTurnContracts(contract, extractDeclaredTurnContract(execution.toolCall));
	}

	const writesAfterLastCancellation = executions
		.slice(lastCancellationIndex + 1)
		.filter(isWriteLedgerToolExecution);
	if (!contract) return deriveImplicitTurnContract(writesAfterLastCancellation);

	// A declaration is the reviewed authority for this turn. Calls outside it are
	// rejected proposals, not evidence that the user commissioned another
	// outcome, so they must never become durable carry-forward authority. The
	// implicit fallback remains only for older/direct paths with no declaration.
	return contract;
}

const SAFE_WRITE_TOOLS_BY_OUTCOME: Partial<
	Record<TurnContractEntityKind, Partial<Record<TurnContractAction, readonly string[]>>>
> = {
	project: {
		create: ['create_onto_project'],
		update: ['update_onto_project'],
		organize: ['reorganize_onto_project_graph']
	},
	task: {
		create: ['create_onto_task'],
		update: ['update_onto_task'],
		move: ['move_onto_task'],
		assign: ['update_onto_task'],
		complete: ['update_onto_task'],
		archive: ['update_onto_task']
	},
	// Table writes are document effects (BuildOS Tables, 2026-10-04).
	document: {
		create: ['create_onto_document', 'create_onto_table'],
		update: ['update_onto_document', 'update_onto_table', 'update_onto_table_rows'],
		move: ['move_document_in_tree'],
		organize: ['move_document_in_tree', 'create_onto_document'],
		archive: ['update_onto_document', 'update_onto_table'],
		restore: ['update_onto_document', 'update_onto_table']
	},
	event: {
		create: ['create_calendar_event'],
		update: ['update_calendar_event'],
		schedule: ['create_calendar_event', 'update_calendar_event']
	},
	calendar: { set: ['set_project_calendar'], schedule: ['set_project_calendar'] },
	goal: {
		create: ['create_onto_goal'],
		update: ['update_onto_goal'],
		archive: ['update_onto_goal']
	},
	plan: { create: ['create_onto_plan'], update: ['update_onto_plan'] },
	milestone: { create: ['create_onto_milestone'], update: ['update_onto_milestone'] },
	risk: { create: ['create_onto_risk'], update: ['update_onto_risk'] },
	relationship: { link: ['link_onto_entities'] },
	entity: { tag: ['tag_onto_entity'] }
};

/**
 * Returns only non-destructive tools that can make progress on a contract.
 * This is recovery routing, not the contract's meaning or its fulfillment test.
 */
export function getSafeWriteToolNamesForTurnContract(
	contract: TurnContract | null | undefined
): string[] {
	if (!contract) return [];
	return Array.from(
		new Set(
			contract.outcomes.flatMap(
				(outcome) => SAFE_WRITE_TOOLS_BY_OUTCOME[outcome.entityKind]?.[outcome.action] ?? []
			)
		)
	);
}

function actionMatches(expected: TurnContractAction, entry: WriteLedgerEntry): boolean {
	const actual = entry.action ?? '';
	if (expected === actual) return true;
	if (expected === 'organize') return actual === 'move' || actual === 'organize';
	if (expected === 'schedule')
		return actual === 'create' || actual === 'update' || actual === 'set';
	if (actual !== 'update') return false;
	if (expected === 'assign') {
		return Boolean(
			entry.changedFields?.some((field) =>
				['assignee_actor_ids', 'assignee_handles'].includes(field)
			)
		);
	}
	if (expected === 'complete')
		return Boolean(
			entry.changedFields?.includes('state_key') &&
				['done', 'completed'].includes(entry.stateKey ?? '')
		);
	if (expected === 'archive')
		return (
			entry.changedValues?.archived === 'true' ||
			Boolean(
				entry.changedFields?.includes('state_key') &&
					['archived', 'cancelled'].includes(entry.stateKey ?? '')
			)
		);
	if (expected === 'restore') {
		return Boolean(entry.stateKey && !['archived', 'cancelled'].includes(entry.stateKey));
	}
	return false;
}

function entityMatches(expected: TurnContractEntityKind, actual: string): boolean {
	return expected === 'entity' || expected === actual;
}

export type TurnContractLabelBindings = ReadonlyMap<string, string>;

function declaredTitle(outcome: TurnContractOutcome): string | undefined {
	const titleField = normalizeOutcomeFieldName('title', outcome.entityKind);
	return outcome.changes?.find((change) => change.field === titleField)?.value;
}

/**
 * Bind each labelled create outcome to the entity that fulfilled it. Pure and
 * monotonic over the ledger; each ledger entry binds at most one label.
 *
 * Sources, in order: a successful same-kind create whose title key equals the
 * declared title; unique containment between the two keys; elimination when
 * exactly one labelled outcome and one unmatched create remain; and a
 * successful parent-by-title move whose resolved parent title matches (the
 * one-phase grouping path creates the parent without a separate create call).
 */
export function bindTurnContractLabels(
	contract: TurnContract | null | undefined,
	ledger: readonly WriteLedgerEntry[]
): Map<string, string> {
	const bindings = new Map<string, string>();
	if (!contract) return bindings;
	const labelled = contract.outcomes.filter(
		(outcome): outcome is TurnContractOutcome & { label: string } =>
			Boolean(outcome.label) && outcome.action === 'create'
	);
	if (labelled.length === 0) return bindings;
	const creates = ledger.filter(
		(entry) =>
			entry.status === 'success' &&
			entry.action === 'create' &&
			Boolean(entry.entityId) &&
			Boolean(entry.title)
	);
	const used = new Set<string>();
	const bind = (label: string, entityId: string): void => {
		if (bindings.has(label) || used.has(entityId)) return;
		bindings.set(label, entityId);
		used.add(entityId);
	};
	const kindMatches = (outcome: TurnContractOutcome, entry: WriteLedgerEntry): boolean =>
		Boolean(entry.entityKind && entityMatches(outcome.entityKind, entry.entityKind));

	// 1. Exact title key.
	for (const outcome of labelled) {
		const title = declaredTitle(outcome);
		if (!title) continue;
		const key = titleKey(title);
		if (!key) continue;
		const match = creates.find(
			(entry) =>
				!used.has(entry.entityId!) &&
				kindMatches(outcome, entry) &&
				titleKey(entry.title!) === key
		);
		if (match) bind(outcome.label, match.entityId!);
	}
	// 2. Unique containment (one key contains the other, exactly one pair).
	for (const outcome of labelled) {
		if (bindings.has(outcome.label)) continue;
		const title = declaredTitle(outcome);
		const key = title ? titleKey(title) : '';
		if (!key) continue;
		const matches = creates.filter((entry) => {
			if (used.has(entry.entityId!) || !kindMatches(outcome, entry)) return false;
			const entryKey = titleKey(entry.title!);
			return entryKey.length > 0 && (entryKey.includes(key) || key.includes(entryKey));
		});
		if (matches.length === 1) bind(outcome.label, matches[0]!.entityId!);
	}
	// 3. Elimination: one unbound label, one unmatched create of that kind.
	const unbound = labelled.filter((outcome) => !bindings.has(outcome.label));
	if (unbound.length === 1) {
		const outcome = unbound[0]!;
		const remaining = creates.filter(
			(entry) => !used.has(entry.entityId!) && kindMatches(outcome, entry)
		);
		if (remaining.length === 1) bind(outcome.label, remaining[0]!.entityId!);
	}
	// 4. Parent-by-title moves resolved the parent without a create call.
	for (const outcome of labelled) {
		if (bindings.has(outcome.label)) continue;
		if (!entityMatches(outcome.entityKind, 'document')) continue;
		const title = declaredTitle(outcome);
		const key = title ? titleKey(title) : '';
		if (!key) continue;
		const move = ledger.find(
			(entry) =>
				entry.status === 'success' &&
				entry.toolName === 'move_document_in_tree' &&
				Boolean(entry.parentId) &&
				Boolean(entry.parentTitle) &&
				titleKey(entry.parentTitle!) === key
		);
		if (move) bind(outcome.label, move.parentId!);
	}
	return bindings;
}

/** Fields every table write can prove (write-ledger `tableEffectFields`). */
const TABLE_CORE_EFFECT_FIELDS: ReadonlySet<string> = new Set(['columns', 'rows', 'cells']);
/** Scalar document fields a table write can carry as exact values. */
const TABLE_SCALAR_CHANGE_FIELDS: ReadonlySet<string> = new Set(['title', 'description']);

/**
 * BuildOS Tables (2026-10-04): a table write proves `columns`, `rows`, `cells`
 * and the snake_case names of the columns it wrote, never which row or what
 * value (the ledger records keys only). A reviewer checklist that names table
 * work as a field ("Salary range cell for Palantir (JOB-001)") or as a value
 * change ("column name" = "Salary range") can therefore never be proven, and
 * every such turn closed as unfinished after the writes landed (prod, Oct 4).
 *
 * For an outcome whose successful effects on its targets all came from table
 * writes, keep only the provable vocabulary: core fields, column fields some
 * table write produced, and scalar title/description changes. Everything else
 * stays in the outcome description. This compares declared field names with a
 * fixed set and the ledger, so it reads no prose.
 */
function scopeTableOutcomeToProvableFields(
	outcome: TurnContractOutcome,
	ledger: WriteLedgerEntry[]
): TurnContractOutcome {
	if (outcome.entityKind !== 'document') return outcome;
	const targetEntries = ledger.filter(
		(entry) =>
			entry.status === 'success' &&
			entry.entityKind === 'document' &&
			(outcome.targetIds.length === 0 ||
				Boolean(entry.entityId && outcome.targetIds.includes(entry.entityId)))
	);
	if (
		targetEntries.length === 0 ||
		!targetEntries.every((entry) => TABLE_WRITE_TOOL_NAMES.has(entry.toolName))
	) {
		return outcome;
	}
	const writtenFields = new Set(
		targetEntries.flatMap((entry) => (entry.changedFields ?? []).map(normalizeFieldName))
	);
	// Column fields are recorded snake_case ("Salary range" → salary_range).
	const toColumnField = (field: string): string =>
		normalizeOutcomeFieldName(field, outcome.entityKind).split(/\s+/).join('_');
	const requiredFields = outcome.requiredFields
		.map(toColumnField)
		.filter((field) => TABLE_CORE_EFFECT_FIELDS.has(field) || writtenFields.has(field));
	const changes = outcome.changes?.filter((change) =>
		TABLE_SCALAR_CHANGE_FIELDS.has(normalizeOutcomeFieldName(change.field, outcome.entityKind))
	);
	if (
		requiredFields.length === outcome.requiredFields.length &&
		requiredFields.every((field, index) => field === outcome.requiredFields[index]) &&
		(changes?.length ?? 0) === (outcome.changes?.length ?? 0)
	) {
		return outcome;
	}
	return { ...outcome, requiredFields, changes };
}

function resolveOutcome(
	outcome: TurnContractOutcome,
	ledger: WriteLedgerEntry[],
	bindings: TurnContractLabelBindings
): TurnContractOutcomeResult {
	if (outcome.srcLabel || outcome.dstLabel) {
		const endpointChanges: TurnContractChange[] = [];
		for (const [field, label] of [
			['src_id', outcome.srcLabel],
			['dst_id', outcome.dstLabel]
		] as const) {
			if (!label) continue;
			const bound = bindings.get(label);
			if (!bound)
				return {
					id: outcome.id,
					fulfilled: false,
					matchedEffects: 0,
					requiredEffects: 1,
					missingTargetIds: [],
					missingRequiredFields: [field]
				};
			endpointChanges.push({ field, value: bound });
		}
		outcome = {
			...outcome,
			changes: [...(outcome.changes ?? []), ...endpointChanges],
			requiredFields: [
				...outcome.requiredFields,
				...endpointChanges.map((change) => change.field)
			]
		};
	}
	// Binding proves the created entity's identity, not its other postconditions.
	// Keep identity-only parent-by-title grouping valid. Check any other fields
	// against successful creates and subsequent updates to that bound entity.
	let boundCreateId: string | undefined;
	if (outcome.label && outcome.action === 'create') {
		boundCreateId = bindings.get(outcome.label);
		const identityField = normalizeOutcomeFieldName('title', outcome.entityKind);
		const requiredFields = outcome.requiredFields.filter((field) => field !== identityField);
		const changes = outcome.changes?.filter((change) => change.field !== identityField);
		if (!boundCreateId || (requiredFields.length === 0 && (changes?.length ?? 0) === 0)) {
			return {
				id: outcome.id,
				fulfilled: Boolean(boundCreateId),
				matchedEffects: boundCreateId ? 1 : 0,
				requiredEffects: outcome.minimumSuccessfulEffects,
				missingTargetIds: [],
				missingRequiredFields: boundCreateId ? [] : [identityField]
			};
		}
		outcome = { ...outcome, targetIds: [boundCreateId], requiredFields, changes };
	}
	outcome = scopeTableOutcomeToProvableFields(outcome, ledger);
	const boundParentId = outcome.parentLabel ? bindings.get(outcome.parentLabel) : undefined;
	if (outcome.parentLabel && !boundParentId) {
		return {
			id: outcome.id,
			fulfilled: false,
			matchedEffects: 0,
			requiredEffects: outcome.minimumSuccessfulEffects,
			missingTargetIds: [...outcome.targetIds],
			missingRequiredFields: ['parent_id'],
			unboundParentLabel: outcome.parentLabel
		};
	}
	const candidates = ledger.filter(
		(entry) =>
			entry.status === 'success' &&
			Boolean(
				entry.action &&
					(actionMatches(outcome.action, entry) ||
						(boundCreateId && entry.action === 'update'))
			) &&
			Boolean(entry.entityKind && entityMatches(outcome.entityKind, entry.entityKind)) &&
			(outcome.targetIds.length === 0 ||
				Boolean(entry.entityId && outcome.targetIds.includes(entry.entityId))) &&
			(boundParentId === undefined ||
				(entry.changedValues?.parent_id ?? entry.parentId) === boundParentId)
	);
	const requiredFields = outcome.requiredFields.map((field) =>
		normalizeOutcomeFieldName(field, outcome.entityKind)
	);
	const candidatesForTarget = (targetId: string): WriteLedgerEntry[] =>
		candidates.filter((entry) => entry.entityId === targetId);
	const entriesMeetPostconditions = (entries: WriteLedgerEntry[]): boolean => {
		const fields = new Set(
			entries.flatMap((entry) => (entry.changedFields ?? []).map(normalizeFieldName))
		);
		if (!requiredFields.every((field) => fields.has(field))) return false;
		const finalValues = new Map<string, string>();
		for (const entry of entries) {
			// An overwritten field with no provable scalar invalidates an earlier
			// value; the earlier receipt must not prove the final state.
			for (const field of entry.changedFields ?? [])
				finalValues.delete(normalizeFieldName(field));
			for (const [field, value] of Object.entries(entry.changedValues ?? {})) {
				finalValues.set(normalizeFieldName(field), value);
			}
		}
		return (outcome.changes ?? []).every((change) => {
			const field = normalizeOutcomeFieldName(change.field, outcome.entityKind);
			const actual = finalValues.get(field);
			if (actual === undefined) return false;
			// Titles are compared by identity key: decoration is not a postcondition.
			return field === 'title'
				? titleKey(actual) === titleKey(change.value)
				: actual === change.value;
		});
	};
	const matchedCandidateTargetIds = Array.from(
		new Set(candidates.map((entry) => entry.entityId).filter((id): id is string => Boolean(id)))
	).filter((targetId) => entriesMeetPostconditions(candidatesForTarget(targetId)));
	const matchedTargetIds = new Set(matchedCandidateTargetIds);
	const missingTargetIds = outcome.targetIds.filter((id) => !matchedTargetIds.has(id));
	const missingRequiredFields =
		outcome.targetIds.length > 0
			? outcome.targetIds.flatMap((targetId) => {
					const targetCandidates = candidatesForTarget(targetId);
					return requiredFields
						.filter(
							(field) =>
								!targetCandidates.some((entry) =>
									(entry.changedFields ?? [])
										.map(normalizeFieldName)
										.includes(field)
								)
						)
						.map((field) => `${targetId}.${field}`);
				})
			: requiredFields.filter(
					(field) =>
						!candidates.some((entry) =>
							(entry.changedFields ?? []).map(normalizeFieldName).includes(field)
						)
				);
	const fieldCompleteCandidates = candidates.filter((entry) =>
		entriesMeetPostconditions([entry])
	);
	const distinctEffects =
		outcome.targetIds.length > 0
			? matchedTargetIds.size
			: new Set(
					fieldCompleteCandidates.map(
						(entry, index) =>
							entry.entityId ?? entry.effectId ?? `${entry.toolName}:${index}`
					)
				).size;
	// targetIds bound the eligible target set; minimumSuccessfulEffects is the
	// semantic completion cardinality. The default equals the target count, but
	// an explicitly reviewed lower minimum permits a bounded partial outcome.
	// Required fields are postconditions and therefore determine which effects
	// count; missing optional candidates are diagnostic, not an extra hidden
	// all-target requirement.
	const fulfilled = distinctEffects >= outcome.minimumSuccessfulEffects;
	return {
		id: outcome.id,
		fulfilled,
		matchedEffects: distinctEffects,
		requiredEffects: outcome.minimumSuccessfulEffects,
		missingTargetIds,
		missingRequiredFields
	};
}

export function resolveTurnContractOutcome(params: {
	contract?: TurnContract | null;
	toolExecutions?: FastToolExecution[] | null;
	finishedReason?: string | null;
}): TurnContractResolution {
	const contract = params.contract ?? null;
	if (!contract) {
		return {
			status: params.finishedReason === 'synthesis_failed' ? 'failed' : 'fulfilled',
			fulfilled: params.finishedReason !== 'synthesis_failed',
			outcomes: [],
			contract: null
		};
	}
	const ledger = buildWriteLedger(params.toolExecutions ?? []);
	return resolveTurnContractOutcomeFromLedger(contract, ledger, params.finishedReason);
}

/** Completion evidence only; this never grants permission to execute a write. */
export function resolveTurnContractOutcomeFromLedger(
	contract: TurnContract,
	ledger: WriteLedgerEntry[],
	finishedReason?: string | null,
	labelBindings?: TurnContractLabelBindings
): TurnContractResolution {
	const bindings = labelBindings ?? bindTurnContractLabels(contract, ledger);
	const outcomes = contract.outcomes.map((outcome) => resolveOutcome(outcome, ledger, bindings));
	const fulfilled = outcomes.every((outcome) => outcome.fulfilled);
	return {
		status: fulfilled
			? 'fulfilled'
			: finishedReason === 'supervisor_question'
				? 'blocked'
				: 'unfulfilled',
		fulfilled,
		outcomes,
		contract
	};
}

export function hasSuccessfulDurableEffects(
	toolExecutions: FastToolExecution[] | null | undefined
): boolean {
	return (toolExecutions ?? []).some(
		(execution) => isWriteLedgerToolExecution(execution) && didGatewayExecSucceed(execution)
	);
}
