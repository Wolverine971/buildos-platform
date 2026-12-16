// apps/web/src/lib/tests/agentic-e2e/harness/attribution.ts
import type { TypedSupabaseClient } from '@buildos/supabase-client';
import { getUsageLogsForStreamRun, type LlmUsageLogRow } from './telemetry';

export type HarnessOutcomeClass =
	| 'native'
	| 'self_repaired'
	| 'supervisor_rescued'
	| 'unattributed';

export interface HarnessLlmPassAttribution {
	pass: number;
	passRole: string | null;
	requestedProfile: string | null;
	requestedModels: string[];
	model: string | null;
	provider: string | null;
	finishedReason: string | null;
	streamRetryCount: number;
}

export interface HarnessInterventions {
	projectCreateStopRepair: boolean;
	gatewayMutationStopRepair: boolean;
	skillGateStopRepair: boolean;
	gatewaySchemaRepair: boolean;
	gatewayCreateFieldRepair: boolean;
	validationRepairRounds: number;
	readLoopRepairRank: number;
	forcedSynthesisPasses: number;
	writeIntentCarveOut: boolean;
	lengthContinuations: number;
	documentOrganizationRecovery: boolean;
	finalizationGuard: boolean;
	supervisorRecoveryDecisions: number;
	streamRetries: number;
	evalScaffoldVariant: string | null;
	evalScaffoldFingerprint: string | null;
	evalScaffoldConfig: Record<string, unknown> | null;
	evalPinnedModels: string[];
}

export interface HarnessTurnAttribution {
	passes: HarnessLlmPassAttribution[];
	interventions: HarnessInterventions | null;
	outcomeClass: HarnessOutcomeClass;
	/** Why a worker turn is unattributed, in plain words, so a failed run explains itself. */
	unattributedReason?: string;
}

type AttributionEventRow = {
	event_type: string;
	payload: unknown;
	sequence_index: number;
};

const SELF_REPAIR_KEYS: Array<keyof HarnessInterventions> = [
	'projectCreateStopRepair',
	'gatewayMutationStopRepair',
	'skillGateStopRepair',
	'gatewaySchemaRepair',
	'gatewayCreateFieldRepair',
	'validationRepairRounds',
	'readLoopRepairRank',
	'lengthContinuations',
	'streamRetries'
];

export function classifyHarnessOutcome(
	passes: HarnessLlmPassAttribution[],
	interventions: HarnessInterventions | null
): HarnessOutcomeClass {
	if (
		passes.length === 0 ||
		!interventions ||
		passes.some((pass) => !pass.model || !pass.provider || !pass.passRole)
	) {
		return 'unattributed';
	}
	if (
		interventions.forcedSynthesisPasses > 0 ||
		interventions.writeIntentCarveOut ||
		interventions.documentOrganizationRecovery ||
		interventions.finalizationGuard ||
		interventions.supervisorRecoveryDecisions > 0
	) {
		return 'supervisor_rescued';
	}
	if (SELF_REPAIR_KEYS.some((key) => isInterventionActive(interventions[key]))) {
		return 'self_repaired';
	}
	return 'native';
}

export async function readTurnAttribution(
	admin: TypedSupabaseClient,
	streamRunId: string,
	options: { timeoutMs?: number; intervalMs?: number } = {}
): Promise<HarnessTurnAttribution> {
	const strict = process.env.AGENTIC_ASSERT_TELEMETRY === 'true';
	const deadline = Date.now() + (options.timeoutMs ?? (strict ? 15000 : 1500));
	const intervalMs = options.intervalMs ?? 300;
	let attribution: HarnessTurnAttribution = {
		passes: [],
		interventions: null,
		outcomeClass: 'unattributed'
	};

	do {
		const { data, error } = await admin
			.from('chat_turn_events')
			.select('event_type, payload, sequence_index')
			.eq('stream_run_id', streamRunId)
			.in('event_type', ['llm_pass_completed', 'orchestration_interventions'])
			.order('sequence_index', { ascending: true });
		if (error) {
			throw new Error(`[agentic-e2e] failed to read model attribution: ${error.message}`);
		}

		attribution = buildTurnAttributionFromEvents((data as AttributionEventRow[] | null) ?? []);
		if (attribution.outcomeClass !== 'unattributed') return attribution;
		if (Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, intervalMs));
	} while (Date.now() < deadline);

	return attribution;
}

/**
 * The P1 worker does not run the legacy web orchestrator, so it has no
 * llm_pass_completed or orchestration_interventions events. Its provider
 * boundary instead attributes every request in llm_usage_logs. Keep that
 * native evidence path explicit so a worker gate cannot pass on absent or
 * legacy-only telemetry.
 */
export async function readWorkerTurnAttribution(
	admin: TypedSupabaseClient,
	streamRunId: string,
	options: { timeoutMs?: number; intervalMs?: number } = {}
): Promise<HarnessTurnAttribution> {
	const strict = process.env.AGENTIC_ASSERT_TELEMETRY === 'true';
	const deadline = Date.now() + (options.timeoutMs ?? (strict ? 15000 : 1500));
	const intervalMs = options.intervalMs ?? 300;
	let attribution: HarnessTurnAttribution = {
		passes: [],
		interventions: null,
		outcomeClass: 'unattributed'
	};

	do {
		const rows = await getUsageLogsForStreamRun(admin, streamRunId);
		attribution = buildWorkerTurnAttributionFromUsage(rows);
		if (attribution.outcomeClass !== 'unattributed') return attribution;
		if (Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, intervalMs));
	} while (Date.now() < deadline);

	return attribution;
}

/**
 * Every kind of usage row the chat worker writes against a turn: the acting and
 * review passes, Jev's tool selection, and the receipts tools write when they
 * spend money (a web search, the check on fetched web text, the document
 * drafter, the context finder, email and knowledge lookups).
 *
 * The list was three names long, so a turn whose model searched the web was
 * reported as "missing attribution" although every row named its model and
 * provider (writer battery, 2026-12-15: two `agentic_chat_web_search` rows and
 * three `web_content_check` rows failed a correct turn before the judge ran).
 * It is still a list, not "anything goes": a row of a kind the chat worker does
 * not write (the legacy web lane, another job) keeps the turn unattributed.
 * `attribution.test.ts` reads the worker source and fails, for free, when the
 * worker gains a kind of row that is not listed here.
 */
export const WORKER_TURN_OPERATION_TYPES: readonly string[] = [
	'agentic_chat_worker_stream',
	'agentic_chat_tool_selection',
	'agentic_chat_web_navigation',
	'agentic_chat_web_search',
	'web_content_check',
	'agentic_chat_document_draft',
	'agentic_chat_document_draft_check',
	'agentic_chat_artifact_write',
	'agentic_chat_context_finder',
	'agentic_chat_context_finder_chat',
	'agentic_chat_context_finder_global',
	'agentic_chat_context_finder_parent',
	'agentic_chat_email_scan',
	'agentic_chat_email_search_provenance',
	'knowledge_explore_search',
	'knowledge_explore_extract',
	'knowledge_explore_site_walk'
];

const WORKER_PASS_OPERATION_TYPES = new Set(WORKER_TURN_OPERATION_TYPES);

export function buildWorkerTurnAttributionFromUsage(
	rows: LlmUsageLogRow[]
): HarnessTurnAttribution {
	// Jev passes and tool receipts are paid worker rows too. Keep them in the
	// audit; ignoring them hides cost, while treating them as legacy passes
	// rejects every turn that used one despite complete attribution.
	const attributedRows = rows.filter((row) =>
		WORKER_PASS_OPERATION_TYPES.has(row.operation_type)
	);
	const passes = attributedRows.map((row, index) => ({
		pass: index + 1,
		passRole: row.operation_type,
		requestedProfile: row.profile,
		requestedModels: row.model_requested ? [row.model_requested] : [],
		model: row.model_used || null,
		provider: row.provider,
		finishedReason: null,
		streamRetryCount: 0
	}));
	const unrecognized = [
		...new Set(
			rows
				.filter((row) => !WORKER_PASS_OPERATION_TYPES.has(row.operation_type))
				.map((row) => row.operation_type || '(none)')
		)
	];
	const anonymous = passes.filter((pass) => !pass.model || !pass.provider || !pass.passRole);
	const unattributedReason =
		rows.length === 0
			? 'no usage rows were recorded for the turn'
			: !rows.some((row) => row.operation_type === 'agentic_chat_worker_stream')
				? 'no acting model pass (agentic_chat_worker_stream) was recorded'
				: unrecognized.length > 0
					? `usage rows of a kind the chat worker is not known to write: ${unrecognized.join(', ')}`
					: anonymous.length > 0
						? `${anonymous.length} usage row(s) name no model or provider: ${[...new Set(anonymous.map((pass) => pass.passRole))].join(', ')}`
						: null;

	return {
		passes,
		interventions: null,
		outcomeClass: unattributedReason ? 'unattributed' : 'native',
		...(unattributedReason ? { unattributedReason } : {})
	};
}

export function buildTurnAttributionFromEvents(
	rows: AttributionEventRow[]
): HarnessTurnAttribution {
	const passes = rows
		.filter((row) => row.event_type === 'llm_pass_completed')
		.map((row) => parsePass(row.payload));
	const interventionRow = [...rows]
		.reverse()
		.find((row) => row.event_type === 'orchestration_interventions');
	const interventions = interventionRow ? parseInterventions(interventionRow.payload) : null;
	return { passes, interventions, outcomeClass: classifyHarnessOutcome(passes, interventions) };
}

function parsePass(payload: unknown): HarnessLlmPassAttribution {
	const value = asRecord(payload);
	return {
		pass: asNumber(value.pass),
		passRole: asString(value.pass_role),
		requestedProfile: asString(value.requested_profile),
		requestedModels: asStringArray(value.requested_models),
		model: asString(value.model),
		provider: asString(value.provider),
		finishedReason: asString(value.finished_reason),
		streamRetryCount: asNumber(value.stream_retry_count)
	};
}

function parseInterventions(payload: unknown): HarnessInterventions {
	const value = asRecord(payload);
	return {
		projectCreateStopRepair: value.projectCreateStopRepair === true,
		gatewayMutationStopRepair: value.gatewayMutationStopRepair === true,
		skillGateStopRepair: value.skillGateStopRepair === true,
		gatewaySchemaRepair: value.gatewaySchemaRepair === true,
		gatewayCreateFieldRepair: value.gatewayCreateFieldRepair === true,
		validationRepairRounds: asNumber(value.validationRepairRounds),
		readLoopRepairRank: asNumber(value.readLoopRepairRank),
		forcedSynthesisPasses: asNumber(value.forcedSynthesisPasses),
		writeIntentCarveOut: value.writeIntentCarveOut === true,
		lengthContinuations: asNumber(value.lengthContinuations),
		documentOrganizationRecovery: value.documentOrganizationRecovery === true,
		finalizationGuard: value.finalizationGuard === true,
		supervisorRecoveryDecisions: asNumber(value.supervisorRecoveryDecisions),
		streamRetries: asNumber(value.streamRetries),
		evalScaffoldVariant: asString(value.eval_scaffold_variant),
		evalScaffoldFingerprint: asString(value.eval_scaffold_fingerprint),
		evalScaffoldConfig: asOptionalRecord(value.eval_scaffold_config),
		evalPinnedModels: asStringArray(value.eval_pinned_models)
	};
}

function isInterventionActive(value: HarnessInterventions[keyof HarnessInterventions]): boolean {
	return value === true || (typeof value === 'number' && value > 0);
}

function asRecord(value: unknown): Record<string, unknown> {
	return value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function asOptionalRecord(value: unknown): Record<string, unknown> | null {
	const record = asRecord(value);
	return Object.keys(record).length > 0 ? record : null;
}

function asString(value: unknown): string | null {
	return typeof value === 'string' && value.trim() ? value : null;
}

function asNumber(value: unknown): number {
	return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function asStringArray(value: unknown): string[] {
	return Array.isArray(value)
		? value.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
		: [];
}
