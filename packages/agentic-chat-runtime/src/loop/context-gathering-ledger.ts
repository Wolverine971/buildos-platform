// packages/agentic-chat-runtime/src/loop/context-gathering-ledger.ts
import type { ChatToolCall, ContextUsageSnapshot, JsonValue } from '@buildos/shared-types';
import { canonicalizeAgenticChatJson } from '@buildos/shared-types';
import { getAgenticChatLoopToolCatalog } from './tool-catalog';
import { extractSearchResultCount } from './search-telemetry';
import { parseToolArguments } from './tool-arguments';
import type { FastToolExecution } from './shared';
import type { RoundToolPattern } from './round-analysis';

export type ContextSaturationStatusName = 'open' | 'narrowing' | 'saturated' | 'must_synthesize';

export type ContextSaturationStatus = {
	status: ContextSaturationStatusName;
	roundsRemaining: number;
	readRounds: number;
	writeRounds: number;
	lowNoveltyRounds: number;
	searchedCount: number;
	seenEntityCount: number;
	semanticReadMisses: number;
	totalModelPayloadChars: number;
	newEvidenceThisRound: boolean;
	reasons: string[];
};

export type ContextGatheringObservation = {
	status: ContextSaturationStatus;
	message: string | null;
	forceSynthesis: boolean;
};

type ObserveToolRoundParams = {
	roundExecutions: FastToolExecution[];
	roundPattern: RoundToolPattern;
	roundReachedWriteExecutor?: boolean;
	toolRounds: number;
	maxToolRounds: number;
	modelPayloadChars: number;
	liveContextUsage?: ContextUsageSnapshot;
};

const STATUS_RANK: Record<ContextSaturationStatusName, number> = {
	open: 0,
	narrowing: 1,
	saturated: 2,
	must_synthesize: 3
};
const STATUS_BY_RANK: ContextSaturationStatusName[] = [
	'open',
	'narrowing',
	'saturated',
	'must_synthesize'
];

// Floor by read-round count since the last write round, independent of
// novelty. The novelty ladder above it can only raise the status
// (AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08 F19: one read-saturation message per round).
const READ_ROUND_COUNT_FLOOR: ReadonlyArray<{
	rounds: number;
	status: ContextSaturationStatusName;
}> = [
	{ rounds: 8, status: 'must_synthesize' },
	{ rounds: 6, status: 'saturated' },
	{ rounds: 3, status: 'narrowing' }
];

const SEARCH_ARG_KEYS = ['query', 'q', 'search', 'term'];

export class ContextGatheringLedger {
	private readRounds = 0;
	private writeRounds = 0;
	private totalModelPayloadChars = 0;
	private lowNoveltyRounds = 0;
	private repeatedSearchRounds = 0;
	private seenEntityIds = new Set<string>();
	private openedEntityIds = new Set<string>();
	private openedReadEvidenceKeys = new Set<string>();
	private semanticReadMisses = 0;
	private searchAttempts = new Map<string, { label: string; count: number }>();
	private lastEmittedStatusRank = 0;

	observeToolRound(params: ObserveToolRoundParams): ContextGatheringObservation {
		this.totalModelPayloadChars += Math.max(0, params.modelPayloadChars);
		const roundReachedWriteExecutor =
			params.roundReachedWriteExecutor ?? params.roundPattern.hasWriteOps;
		if (roundReachedWriteExecutor) {
			// A write round is progress: the whole ladder restarts, so reads that
			// preceded the write cannot force the turn tool-free right after it.
			this.writeRounds += 1;
			this.lowNoveltyRounds = 0;
			this.repeatedSearchRounds = 0;
			this.lastEmittedStatusRank = 0;
			return this.buildObservation('open', params, {
				newEvidenceThisRound: false,
				reasons: []
			});
		}

		// Control-only rounds (declarations, reviewer decisions) gather nothing
		// and leave the ladder where it is.
		if (
			params.roundPattern.readOps.length === 0 &&
			params.roundPattern.researchOps.length === 0
		) {
			return this.buildObservation('open', params, {
				newEvidenceThisRound: false,
				reasons: []
			});
		}

		// Mixed web-research + internal-read rounds use the dedicated research
		// budget in the orchestrator. They still count toward the read-round
		// floor, but never feed the low-novelty ladder.
		if (params.roundPattern.researchOps.length > 0) {
			const { status, reasons } = this.evaluateStatus(params, null);
			return this.buildObservation(status, params, {
				newEvidenceThisRound: false,
				reasons
			});
		}

		this.readRounds += 1;
		const roundEntityIds = new Set<string>();
		const roundOpenedEntityIds = new Set<string>();
		const roundReadEvidenceKeys = new Set<string>();
		const roundSearchKeys = new Set<string>();
		const roundSearchAttempts: Array<{ key: string; label: string }> = [];
		let roundSemanticReadMisses = 0;

		for (const execution of params.roundExecutions) {
			if (!execution.result.success) continue;
			const unwrappedPayload = unwrapGatewayResult(execution.result.result);
			const semanticReadMiss = isSemanticReadMiss(execution, unwrappedPayload);
			if (semanticReadMiss) {
				roundSemanticReadMisses += 1;
				this.semanticReadMisses += 1;
			}
			for (const search of extractSearchAttempts(execution.toolCall)) {
				roundSearchKeys.add(search.key);
				roundSearchAttempts.push(search);
			}
			for (const id of extractEntityIds(unwrappedPayload)) {
				roundEntityIds.add(id);
			}
			if (isDetailReadOperation(execution.toolCall)) {
				for (const id of extractPrimaryEntityIds(unwrappedPayload)) {
					roundOpenedEntityIds.add(id);
				}
				if (!semanticReadMiss) {
					const readEvidenceKey = extractDetailReadEvidenceKey(execution.toolCall);
					if (readEvidenceKey) roundReadEvidenceKeys.add(readEvidenceKey);
					for (const id of extractToolArgumentIds(execution.toolCall)) {
						roundOpenedEntityIds.add(id);
					}
				}
			}
		}

		const newEntityIds = Array.from(roundEntityIds).filter((id) => !this.seenEntityIds.has(id));
		for (const id of roundEntityIds) {
			this.seenEntityIds.add(id);
		}
		const newOpenedEntityIds = Array.from(roundOpenedEntityIds).filter(
			(id) => !this.openedEntityIds.has(id)
		);
		for (const id of roundOpenedEntityIds) {
			this.openedEntityIds.add(id);
		}
		const newReadEvidenceKeys = Array.from(roundReadEvidenceKeys).filter(
			(key) => !this.openedReadEvidenceKeys.has(key)
		);
		for (const key of roundReadEvidenceKeys) {
			this.openedReadEvidenceKeys.add(key);
		}

		const repeatedSearchRound =
			roundSearchKeys.size > 0 &&
			Array.from(roundSearchKeys).every((key) => this.searchAttempts.has(key));
		if (repeatedSearchRound) {
			this.repeatedSearchRounds += 1;
		} else if (roundSearchKeys.size > 0) {
			this.repeatedSearchRounds = 0;
		}

		for (const search of roundSearchAttempts) {
			const existing = this.searchAttempts.get(search.key);
			this.searchAttempts.set(search.key, {
				label: search.label,
				count: (existing?.count ?? 0) + 1
			});
		}

		const newEvidenceThisRound =
			newEntityIds.length > 0 ||
			newOpenedEntityIds.length > 0 ||
			newReadEvidenceKeys.length > 0;
		if (newEvidenceThisRound) {
			this.lowNoveltyRounds = 0;
		} else {
			this.lowNoveltyRounds += 1;
		}

		const { status, reasons } = this.evaluateStatus(params, {
			newEvidenceThisRound,
			roundSemanticReadMisses
		});
		return this.buildObservation(status, params, {
			newEvidenceThisRound,
			reasons
		});
	}

	/**
	 * Status = max(count floor, budget guard, novelty ladder). `novelty` is null
	 * for a mixed research round, which counts toward the floor but carries no
	 * novelty signal.
	 */
	private evaluateStatus(
		params: ObserveToolRoundParams,
		novelty: { newEvidenceThisRound: boolean; roundSemanticReadMisses: number } | null
	): { status: ContextSaturationStatusName; reasons: string[] } {
		const reasons: string[] = [];
		const roundsRemaining = params.maxToolRounds - params.toolRounds;
		let rank = STATUS_RANK.open;
		const raise = (status: ContextSaturationStatusName): void => {
			rank = Math.max(rank, STATUS_RANK[status]);
		};

		const contextStatus = params.liveContextUsage?.status;
		if (contextStatus === 'over_budget') {
			reasons.push('context window is over budget');
			raise('must_synthesize');
		} else if (contextStatus === 'near_limit') {
			reasons.push('context window is near limit');
			raise('narrowing');
		}
		// Research-only rounds use their own round allowance, but share the acting context window.
		if (!params.roundPattern.readOps.length) return { status: STATUS_BY_RANK[rank]!, reasons };

		const floor = READ_ROUND_COUNT_FLOOR.find((step) => params.toolRounds >= step.rounds);
		if (floor) {
			reasons.push(`${params.toolRounds} read rounds without a write`);
			raise(floor.status);
		}
		// The configured round budget (CHAT_MAX_TOOL_ROUNDS) is the only thing
		// that ends a read loop below the count floor; a budget of 3 reaches it.
		if (roundsRemaining <= 2) {
			reasons.push(`${roundsRemaining} tool rounds remain`);
			raise('must_synthesize');
		}

		if (novelty) {
			// A wide discovery batch can cover the requested facts in one round.
			// Remind the actor to assess that coverage now, without closing tools
			// needed for a real missing fact or a dependent content projection.
			if (hasCompletedSearchBreadth(params.roundExecutions)) {
				reasons.push('independent scoped searches completed');
				raise('narrowing');
			}
			if (!novelty.newEvidenceThisRound) {
				reasons.push('last read round added no new entity IDs');
			}
			if (novelty.roundSemanticReadMisses > 0) {
				reasons.push(
					`${novelty.roundSemanticReadMisses} semantic read ${novelty.roundSemanticReadMisses === 1 ? 'miss' : 'misses'} this round`
				);
			}
			if (this.lowNoveltyRounds >= 2) {
				reasons.push(`${this.lowNoveltyRounds} consecutive low-novelty read rounds`);
			}
			if (this.repeatedSearchRounds >= 2) {
				reasons.push(`${this.repeatedSearchRounds} repeated search rounds`);
			}

			if (this.lowNoveltyRounds >= 3 || this.repeatedSearchRounds >= 3) {
				raise('must_synthesize');
			} else if (
				this.lowNoveltyRounds >= 2 ||
				this.repeatedSearchRounds >= 2 ||
				(contextStatus === 'near_limit' && this.lowNoveltyRounds >= 1)
			) {
				raise('saturated');
			} else if (this.lowNoveltyRounds >= 1) {
				raise('narrowing');
			}
		}

		return { status: STATUS_BY_RANK[rank]!, reasons };
	}

	private buildObservation(
		statusName: ContextSaturationStatusName,
		params: ObserveToolRoundParams,
		round: {
			newEvidenceThisRound: boolean;
			reasons: string[];
		}
	): ContextGatheringObservation {
		// The status never steps down between write rounds: once a read streak
		// has been told to synthesize, a later round that happens to add one new
		// id does not reopen gathering.
		const evaluatedRank = STATUS_RANK[statusName];
		const shouldEmit = evaluatedRank > this.lastEmittedStatusRank;
		const effectiveRank = Math.max(evaluatedRank, this.lastEmittedStatusRank);
		if (shouldEmit) {
			this.lastEmittedStatusRank = evaluatedRank;
		}
		const status: ContextSaturationStatus = {
			status: STATUS_BY_RANK[effectiveRank]!,
			roundsRemaining: Math.max(0, params.maxToolRounds - params.toolRounds),
			readRounds: this.readRounds,
			writeRounds: this.writeRounds,
			lowNoveltyRounds: this.lowNoveltyRounds,
			searchedCount: this.searchAttempts.size,
			seenEntityCount: this.seenEntityIds.size,
			semanticReadMisses: this.semanticReadMisses,
			totalModelPayloadChars: this.totalModelPayloadChars,
			newEvidenceThisRound: round.newEvidenceThisRound,
			reasons: round.reasons
		};
		return {
			status,
			message: shouldEmit
				? buildContextGatheringMessage(
						status.status,
						round.reasons.includes('independent scoped searches completed')
					)
				: null,
			forceSynthesis: status.status === 'must_synthesize'
		};
	}
}

// One message per level and no counters: every number the earlier message
// carried (rounds, searches, seen entities, misses) was echoed back to users
// by weak models and stripped again by the sanitizer.
function buildContextGatheringMessage(
	status: ContextSaturationStatusName,
	completedSearchBreadth = false
): string {
	if (status === 'must_synthesize') {
		return 'Context gathering: must synthesize. Answer from the loaded evidence now; do not gather more context.';
	}
	if (status === 'saturated') {
		return 'Context gathering: saturated. Only call another read tool if one specific missing fact blocks the answer; otherwise answer from the loaded evidence or perform the requested change now.';
	}
	if (completedSearchBreadth) {
		return 'Context gathering: narrowing. The scoped searches in this batch completed. For a brief status report, answer from loaded record statuses and these results now; report unevidenced real-world progress, approval, or payment as unknown within the checked scope. Do not reopen loaded tasks or expand complete searches into synonyms to prove absence. Read again only for a specific requested fact still missing from loaded evidence, an unopened content projection, or partial or failed coverage; otherwise answer or perform the commissioned change.';
	}
	return 'Context gathering: narrowing. Unless one specific missing fact remains, answer from the loaded evidence or perform the requested change now.';
}

/** Complete results cover their query scope, never the absence of a real-world event. */
function hasCompletedSearchBreadth(executions: FastToolExecution[]): boolean {
	const searches = new Set<string>();
	for (const execution of executions) {
		if (!execution.result.success) return false;
		const payload = unwrapGatewayResult(execution.result.result);
		const record =
			payload && typeof payload === 'object' && !Array.isArray(payload)
				? (payload as Record<string, unknown>)
				: null;
		if (record?.content_truncated === true || record?.truncated === true) return false;
		const attempts = extractSearchAttempts(execution.toolCall);
		if (!attempts.length) continue;
		if (record?.maybe_more !== false || record?.has_more === true || record?.next_cursor) {
			return false;
		}
		for (const attempt of attempts) searches.add(attempt.key);
	}
	return searches.size >= 2;
}

function extractSearchAttempts(toolCall: ChatToolCall): Array<{ key: string; label: string }> {
	const toolName = toolCall.function?.name?.trim() ?? '';
	const registryEntry = getAgenticChatLoopToolCatalog().byToolName[toolName];
	const op = registryEntry?.op ?? toolName;
	if (!isSearchOperation(toolName) && !isSearchOperation(op)) {
		return [];
	}
	const parsed = parseToolArguments(toolCall.function?.arguments);
	const args = parsed.args ?? {};
	const query = SEARCH_ARG_KEYS.map((key) => args[key]).find(
		(value): value is string => typeof value === 'string' && value.trim().length > 0
	);
	const scopeParts = [
		toolName,
		typeof args.project_id === 'string' ? args.project_id : '',
		Array.isArray(args.types) ? args.types.join(',') : ''
	]
		.map((part) => part.trim().toLowerCase())
		.filter(Boolean);
	const normalizedQuery = (query ?? '(empty query)').replace(/\s+/g, ' ').trim().toLowerCase();
	const key = [...scopeParts, normalizedQuery].join('|');
	return [
		{
			key,
			label: query?.replace(/\s+/g, ' ').trim() || `${toolName || op} without query`
		}
	];
}

function isSearchOperation(name: string): boolean {
	const normalized = name.trim().toLowerCase();
	return (
		normalized.startsWith('search_') ||
		normalized.endsWith('.search') ||
		normalized.startsWith('x.search.')
	);
}

function isDetailReadOperation(toolCall: ChatToolCall): boolean {
	const toolName = toolCall.function?.name?.trim() ?? '';
	const registryEntry = getAgenticChatLoopToolCatalog().byToolName[toolName];
	const op = registryEntry?.op ?? toolName;
	const normalizedToolName = toolName.toLowerCase();
	const normalizedOp = op.toLowerCase();
	if (normalizedToolName.startsWith('search_') || normalizedOp.startsWith('x.search.')) {
		return false;
	}
	return (
		normalizedToolName.startsWith('get_') ||
		normalizedToolName.startsWith('read_') ||
		normalizedOp.endsWith('.get') ||
		normalizedOp.endsWith('.read') ||
		normalizedToolName.endsWith('_details')
	);
}

function unwrapGatewayResult(payload: unknown): unknown {
	if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
		return payload;
	}
	const record = payload as Record<string, unknown>;
	if (('ok' in record || 'op' in record || 'meta' in record) && 'result' in record) {
		return record.result;
	}
	return payload;
}

function isSemanticReadMiss(execution: FastToolExecution, payload: unknown): boolean {
	if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
		const record = payload as Record<string, unknown>;
		if (record.found === false || record.exists === false) return true;
	}
	const toolName = execution.toolCall.function?.name?.trim() ?? '';
	return extractSearchResultCount(toolName, payload) === 0;
}

function extractEntityIds(payload: unknown): string[] {
	const ids = new Set<string>();
	collectEntityIds(payload, ids);
	return Array.from(ids);
}

function extractPrimaryEntityIds(payload: unknown): string[] {
	if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
		return [];
	}
	const record = payload as Record<string, unknown>;
	const ids = new Set<string>();
	if (typeof record.id === 'string' && record.id.trim().length > 0) {
		ids.add(record.id.trim());
	}
	for (const key of [
		'project',
		'document',
		'task',
		'goal',
		'plan',
		'milestone',
		'risk',
		'requirement',
		'asset',
		'event'
	]) {
		const value = record[key];
		if (value && typeof value === 'object' && !Array.isArray(value)) {
			const id = (value as Record<string, unknown>).id;
			if (typeof id === 'string' && id.trim().length > 0) {
				ids.add(id.trim());
			}
		}
	}
	return Array.from(ids);
}

function extractToolArgumentIds(toolCall: ChatToolCall): string[] {
	const parsed = parseToolArguments(toolCall.function?.arguments);
	const ids = new Set<string>();
	for (const [key, value] of Object.entries(parsed.args ?? {})) {
		if (!key.endsWith('_id') && key !== 'id') continue;
		if (typeof value === 'string' && value.trim().length > 0) {
			ids.add(value.trim());
		}
	}
	return Array.from(ids);
}

function extractDetailReadEvidenceKey(toolCall: ChatToolCall): string | null {
	const toolName = toolCall.function?.name?.trim().toLowerCase() ?? '';
	if (!toolName) return null;
	const parsed = parseToolArguments(toolCall.function?.arguments);
	const args = parsed.args ?? {};
	// A table query returns rows by handle, not entity ids, so each distinct query
	// (filters, grouping, paging) is its own evidence; a repeat is served by the
	// read memo. Without this every table read after the first looks like a
	// zero-novelty round (BuildOS Tables, 2026-10-04).
	if (toolName === 'read_table_rows') {
		return `${toolName}|${canonicalizeAgenticChatJson(args as JsonValue)}`;
	}
	// A saved text of the chat (tasker 178) is read by ref, part, offset or words, and its
	// result carries no entity id. Each distinct read is new evidence, so reading a long paste
	// part by part never looks like a zero-novelty round; an exact repeat still does.
	if (toolName === 'read_saved_text') {
		const key: Record<string, JsonValue> = {
			ref: typeof args.ref === 'string' ? args.ref.trim().toUpperCase() : null
		};
		for (const name of ['part', 'offset'] as const) {
			const value = args[name];
			if (typeof value === 'number' && Number.isFinite(value)) key[name] = value;
			else if (typeof value === 'string' && value.trim() !== '') key[name] = value.trim();
		}
		if (typeof args.find === 'string' && args.find.trim() !== '') {
			key.find = args.find.trim().replace(/\s+/g, ' ').toLowerCase();
		}
		return `${toolName}|${canonicalizeAgenticChatJson(key)}`;
	}
	const locationKeys = [
		'anchor',
		// read_document_section reads several sections per call (audit 2026-10-17 S8).
		'anchors',
		'section',
		'path',
		'cursor',
		'page',
		'page_number',
		'offset',
		'start',
		'end'
	];
	const location = locationKeys.flatMap((key) => {
		const value = args[key];
		if (Array.isArray(value)) {
			const parts = value.filter((part): part is string => typeof part === 'string');
			return parts.length > 0 ? [[key, parts.join('|')] as const] : [];
		}
		return typeof value === 'string' || typeof value === 'number'
			? [[key, value] as const]
			: [];
	});
	if (location.length === 0) return null;
	return `${toolName}|${JSON.stringify(Object.fromEntries(location))}`;
}

function collectEntityIds(value: unknown, ids: Set<string>): void {
	if (!value) return;
	if (Array.isArray(value)) {
		for (const item of value) {
			collectEntityIds(item, ids);
		}
		return;
	}
	if (typeof value !== 'object') return;

	const record = value as Record<string, unknown>;
	const id = record.id;
	if (typeof id === 'string' && id.trim().length > 0) {
		ids.add(id.trim());
	}

	for (const nested of Object.values(record)) {
		if (nested && typeof nested === 'object') {
			collectEntityIds(nested, ids);
		}
	}
}
