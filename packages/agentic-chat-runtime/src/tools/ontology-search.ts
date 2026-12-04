// packages/agentic-chat-runtime/src/tools/ontology-search.ts
// Phase 4 Slice 18 S3-T10: shared cross-entity ontology search.

import { buildSearchFilter } from '@buildos/shared-agent-ops/utils/search-filter';
import { isValidUUID } from '@buildos/shared-agent-ops/utils/validation-utils';
import { formatPgVectorLiteral } from '@buildos/shared-agent-ops/embeddings/entity-embedding';
import { inferMaterializedToolsFromEntityResults } from '../loop/entity-result-materialization';
import {
	AGENTIC_CHAT_NO_READABLE_PROJECTS_SENTINEL,
	readableProjectIdsFromSummaries
} from './access-port';
import type { AgenticChatSharedReadContextV1 } from './ontology-reads';
import { prepareAgenticChatSearchTerm } from './search-term';
import { withParentProjectResults } from './parent-project-search';
import {
	dedupeSearchRows,
	eventSearchScore,
	eventSearchSnippet,
	normalizeSearchResult,
	rankSearchResult,
	reciprocalRankFuseSearchRows,
	type EventSearchRow,
	type OntologySearchRow
} from './ontology-search-ranking';

export const ONTOLOGY_SEARCH_ALLOWED_TYPES = new Set([
	'project',
	'task',
	'goal',
	'plan',
	'milestone',
	'document',
	'risk',
	'event',
	'requirement',
	'image'
]);

const RPC_BACKED_TYPES = new Set(
	[...ONTOLOGY_SEARCH_ALLOWED_TYPES].filter((type) => type !== 'event')
);
const AGENTIC_SEARCH_TYPES = new Set(
	[...ONTOLOGY_SEARCH_ALLOWED_TYPES].filter((type) => type !== 'event')
);
const NULLISH_PROJECT_ID_SENTINELS = new Set(['none', 'null', 'undefined']);
// Targeted search favors precision over the broader explore_project surface.
// A workspace has far more opportunities for an unrelated vector to clear a
// weak floor, so it uses the stricter threshold. Production calibration puts
// the global true-empty tail at <=0.262 and the stuffed-query recovery at 0.451.
const PROJECT_TARGETED_SEMANTIC_MIN_SIMILARITY = 0.2;
const WORKSPACE_TARGETED_SEMANTIC_MIN_SIMILARITY = 0.3;
// The lexical RPC deliberately admits description-only trigram candidates at
// a raw score of ~0.042. That is useful inside one project, but a workspace-sized
// corpus produces unrelated tail matches. Keep the broader scope above the
// observed production false-positive score (0.046) without weakening project recall.
const WORKSPACE_TARGETED_LEXICAL_MIN_SCORE = 0.05;
// Semantic recall is optional. Bound embedding + vector lookup together so a
// degraded provider cannot consume the entire 30s read-tool deadline. The clock
// starts with the embedding, which overlaps the access checks.
// Project scope: since 20261017180000 the vector read ranks only that project's
// chunks; on prod data (2026-10-17) it took 0.57 s with a cold cache and 9 ms warm,
// and a warm end-to-end search, embedding included, took 0.4-0.6 s. 2.5 s keeps
// 2x headroom over the cold path.
const PROJECT_SEMANTIC_SEARCH_TIMEOUT_MS = 2_500;
// Workspace scope reads every readable chunk; the largest workspace reads ~4x a
// project's pages, so its cold read is not yet proven to fit a shorter budget.
const WORKSPACE_SEMANTIC_SEARCH_TIMEOUT_MS = 5_000;

type SemanticSearchResult = {
	status: 'complete' | 'timed_out' | 'unavailable' | 'not_configured' | 'not_requested';
	rows: OntologySearchRow[];
};

export type SharedOntologySearchRequest = {
	query?: string;
	project_id?: string;
	types?: string[];
	limit?: number;
};

export interface SharedSearchAllProjectsArgs {
	query: string;
	project_id?: string;
	types?: string[];
	limit?: number;
}

export interface SharedSearchProjectArgs {
	project_id: string;
	query: string;
	types?: string[];
	limit?: number;
}

export interface SharedSearchOntologyArgs {
	query: string;
	project_id?: string;
	types?: string[];
	limit?: number;
}

export type OntologySearchPayload = {
	query: string;
	search_scope: 'all_projects' | 'project';
	project_id: string | null;
	total_returned: number;
	maybe_more: boolean;
	search_coverage: {
		lexical: 'complete' | 'not_requested';
		semantic: SemanticSearchResult['status'];
	};
	results: Array<ReturnType<typeof rankSearchResult>>;
	total: number;
	message: string;
};

export class AgenticChatOntologySearchInputError extends Error {
	readonly name = 'AgenticChatOntologySearchInputError';
}

export class AgenticChatOntologySearchProjectNotFoundError extends Error {
	readonly name = 'AgenticChatOntologySearchProjectNotFoundError';

	constructor() {
		super('Project not found');
	}
}

/**
 * A scoped search aimed at a project that was combined into another. Its
 * leftovers (past events) must not be served as the project's state; say where
 * the project went instead, in the gateway's wording (tasker 122).
 */
export class AgenticChatOntologySearchProjectMergedError extends Error {
	readonly name = 'AgenticChatOntologySearchProjectMergedError';
	readonly projectId: string;
	readonly destinationProjectId: string | null;

	constructor(projectId: string, destination: { id: string; name: string | null } | null) {
		super(
			destination?.name
				? `This project was combined into "${destination.name}" and is archived. Use project_id ${destination.id} instead.`
				: 'This project was combined into another project and is archived. Search the project it was combined into instead.'
		);
		this.projectId = projectId;
		this.destinationProjectId = destination?.id ?? null;
	}
}

export class AgenticChatOntologySearchQueryError extends Error {
	readonly name = 'AgenticChatOntologySearchQueryError';
	readonly stage: 'project' | 'rpc' | 'events';
	readonly cause: unknown;
	readonly code?: string;

	constructor(stage: AgenticChatOntologySearchQueryError['stage'], cause: unknown) {
		const message =
			cause instanceof Error
				? cause.message
				: typeof (cause as { message?: unknown } | null)?.message === 'string'
					? String((cause as { message: string }).message)
					: `Ontology search ${stage} query failed`;
		super(message);
		this.stage = stage;
		this.cause = cause;
		const code = (cause as { code?: unknown } | null)?.code;
		if (typeof code === 'string') this.code = code;
	}
}

export function normalizeOptionalOntologySearchProjectId(
	value: unknown
): string | null | 'invalid' {
	if (typeof value !== 'string') return null;
	const trimmed = value.trim();
	if (!trimmed) return null;
	if (NULLISH_PROJECT_ID_SENTINELS.has(trimmed.toLowerCase())) return null;
	return isValidUUID(trimmed) ? trimmed : 'invalid';
}

function normalizeAgenticSearchTypes(types?: string[]): string[] | undefined {
	if (!Array.isArray(types) || types.length === 0) return undefined;
	const normalized = Array.from(
		new Set(
			types
				.map((type) => (typeof type === 'string' ? type.trim().toLowerCase() : ''))
				.filter((type) => AGENTIC_SEARCH_TYPES.has(type))
		)
	);
	return normalized.length > 0 ? normalized : undefined;
}

async function searchEventsForQuery(input: {
	context: AgenticChatSharedReadContextV1;
	projectId: string | null;
	query: string;
	limit: number;
}): Promise<OntologySearchRow[]> {
	const eventFilter = buildSearchFilter(input.query, ['title', 'description', 'location']);
	if (!eventFilter) return [];

	let eventQuery = (input.context.client as any)
		.from('onto_events')
		.select('id, project_id, title, description, location, start_at, state_key, type_key')
		.is('deleted_at', null)
		.or(eventFilter)
		.order('start_at', { ascending: true })
		.limit(input.limit);

	if (input.projectId) {
		eventQuery = eventQuery.eq('project_id', input.projectId);
	} else {
		// The worker uses a service-role client, so RLS alone cannot scope this
		// direct table read. Reuse the host access port's visible-project set so
		// workspace event search has the same owner/member semantics as both RPCs.
		const summaries = await input.context.access.resolveProjectSummaries();
		const readableProjectIds = readableProjectIdsFromSummaries(summaries);
		eventQuery =
			readableProjectIds.length > 0
				? eventQuery.in('project_id', readableProjectIds)
				: eventQuery.eq('project_id', AGENTIC_CHAT_NO_READABLE_PROJECTS_SENTINEL);
	}

	const { data, error } = await eventQuery;
	if (error) throw new AgenticChatOntologySearchQueryError('events', error);

	return ((data as EventSearchRow[] | null) ?? []).map((event) => ({
		type: 'event',
		id: event.id,
		project_id: event.project_id,
		project_name: null,
		title: event.title,
		snippet: eventSearchSnippet(event),
		score: eventSearchScore(event, input.query),
		state_key: event.state_key,
		type_key: event.type_key,
		start_at: event.start_at
	}));
}

async function searchSemanticForQuery(input: {
	context: AgenticChatSharedReadContextV1;
	/**
	 * Settles when the caller's access checks do. The embedding needs only the
	 * query text, so it starts at once; the vector read waits for this.
	 */
	authorizedActorId: Promise<string>;
	projectId: string | null;
	query: string;
	types: string[] | null;
	limit: number;
}): Promise<SemanticSearchResult> {
	const parentSignal = input.context.signal;
	parentSignal?.throwIfAborted();
	if (!input.context.embeddings) return { status: 'not_configured', rows: [] };
	const budgetMs = input.projectId
		? PROJECT_SEMANTIC_SEARCH_TIMEOUT_MS
		: WORKSPACE_SEMANTIC_SEARCH_TIMEOUT_MS;
	const controller = new AbortController();
	const timeoutError = new Error(`Semantic search exceeded its ${budgetMs}ms budget`);
	const onParentAbort = () => controller.abort(parentSignal!.reason);
	parentSignal?.addEventListener('abort', onParentAbort, { once: true });
	const timer = setTimeout(() => controller.abort(timeoutError), budgetMs);
	const signal = controller.signal;
	let onAbort: () => void = () => {};
	// Access failure belongs to the caller, which rethrows it; this channel only
	// cancels its embedding and settles quietly.
	let accessDenied = false;
	try {
		const aborted = new Promise<never>((_resolve, reject) => {
			onAbort = () => reject(signal.reason);
			signal.addEventListener('abort', onAbort, { once: true });
		});
		const rows = await Promise.race([
			aborted,
			(async () => {
				const embedding = input.context.embeddings!.embedQuery(input.query, { signal });
				// Awaited below unless access fails first; never an unhandled rejection.
				embedding.catch(() => undefined);
				const actorId = await input.authorizedActorId.catch((error: unknown) => {
					accessDenied = true;
					controller.abort(error);
					throw error;
				});
				const queryEmbedding = await embedding;
				// A custom port may ignore cancellation. Never dispatch a late database read.
				signal.throwIfAborted();
				const { data, error } = await (input.context.client as any)
					.rpc('onto_search_semantic', {
						p_actor_id: actorId,
						p_query_embedding: formatPgVectorLiteral(queryEmbedding),
						p_project_id: input.projectId ?? undefined,
						p_types: input.types && input.types.length > 0 ? input.types : undefined,
						p_limit: input.limit,
						p_min_similarity: input.projectId
							? PROJECT_TARGETED_SEMANTIC_MIN_SIMILARITY
							: WORKSPACE_TARGETED_SEMANTIC_MIN_SIMILARITY
					})
					.abortSignal(signal);
				signal.throwIfAborted();
				if (error) throw error;
				return ((data as OntologySearchRow[] | null) ?? []).filter(Boolean);
			})()
		]);
		return { status: 'complete', rows };
	} catch (error) {
		if (accessDenied) return { status: 'not_requested', rows: [] };
		// Host cancellation (including the overall read deadline) remains fatal.
		parentSignal?.throwIfAborted();
		const status = signal.reason === timeoutError ? 'timed_out' : 'unavailable';
		console.warn('[ontology-search] semantic channel unavailable; using lexical fallback', {
			status,
			message: error instanceof Error ? error.message : String(error)
		});
		return { status, rows: [] };
	} finally {
		clearTimeout(timer);
		signal.removeEventListener('abort', onAbort);
		parentSignal?.removeEventListener('abort', onParentAbort);
	}
}

/** Resolves the actor and, for a project search, proves read access to a live project. */
/**
 * Where a combined project went, when the actor can read it. Follows the merge
 * chain through `get_project_route_redirect`; any failure falls back to the
 * generic "combined" message rather than failing the search differently.
 */
async function loadMergeDestination(
	context: AgenticChatSharedReadContextV1,
	projectId: string,
	actorId: string
): Promise<{ id: string; name: string | null } | null> {
	try {
		const { data } = await (context.client as any).rpc('get_project_route_redirect', {
			p_project_id: projectId,
			p_actor_id: actorId
		});
		const destinationId =
			data && typeof data === 'object' && data.status === 'merged'
				? data.destination_project_id
				: null;
		if (typeof destinationId !== 'string') return null;
		const { data: destination } = await (context.client as any)
			.from('onto_projects')
			.select('id, name')
			.eq('id', destinationId)
			.is('deleted_at', null)
			.maybeSingle();
		return {
			id: destinationId,
			name: typeof destination?.name === 'string' ? destination.name : null
		};
	} catch {
		return null;
	}
}

/**
 * The scoped project exists and was not combined into another. Shared by
 * search_project and explore_project so both refuse a combined project with the
 * same "use project_id <destination>" answer. Call after the access check.
 */
export async function assertOntologySearchProjectSearchable(
	context: AgenticChatSharedReadContextV1,
	projectId: string,
	actorId: string
): Promise<void> {
	const { data: project, error } = await (context.client as any)
		.from('onto_projects')
		.select('id, merged_into_project_id')
		.eq('id', projectId)
		.is('deleted_at', null)
		.maybeSingle();
	if (error) throw new AgenticChatOntologySearchQueryError('project', error);
	if (!project) throw new AgenticChatOntologySearchProjectNotFoundError();
	if (project.merged_into_project_id) {
		throw new AgenticChatOntologySearchProjectMergedError(
			projectId,
			await loadMergeDestination(context, projectId, actorId)
		);
	}
}

async function authorizeOntologySearch(
	context: AgenticChatSharedReadContextV1,
	projectId: string | null
): Promise<string> {
	const actorId = await context.access.getActorId();
	context.signal?.throwIfAborted();
	if (projectId) {
		await context.access.assertProjectAccess(projectId, 'read');
		context.signal?.throwIfAborted();
		await assertOntologySearchProjectSearchable(context, projectId, actorId);
	}
	context.signal?.throwIfAborted();
	return actorId;
}

/** Route-compatible ontology search over the injected client and access port. */
export async function searchOntologyEntities(
	context: AgenticChatSharedReadContextV1,
	request: SharedOntologySearchRequest,
	options: { now?: () => number } = {}
): Promise<OntologySearchPayload> {
	context.signal?.throwIfAborted();
	const query = typeof request.query === 'string' ? request.query.trim() : '';
	if (!query) throw new AgenticChatOntologySearchInputError('Query is required');

	const normalizedProjectId = normalizeOptionalOntologySearchProjectId(request.project_id);
	if (normalizedProjectId === 'invalid') {
		throw new AgenticChatOntologySearchInputError('Invalid project_id');
	}
	const projectId = normalizedProjectId;

	const validRequestedTypes =
		Array.isArray(request.types) && request.types.length
			? request.types
					.map((type) => (typeof type === 'string' ? type.trim() : ''))
					.filter((type) => type && ONTOLOGY_SEARCH_ALLOWED_TYPES.has(type))
			: [];
	const requestedTypes = validRequestedTypes.length > 0 ? validRequestedTypes : null;
	const shouldSearchEvents = requestedTypes === null || requestedTypes.includes('event');
	const rpcTypes = requestedTypes
		? requestedTypes.filter((type) => RPC_BACKED_TYPES.has(type))
		: null;

	const rawLimit =
		request.limit !== undefined &&
		request.limit !== null &&
		Number.isFinite(Number(request.limit))
			? Number(request.limit)
			: null;
	const limit = rawLimit && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 50) : 50;
	const candidateLimit = Math.min(50, Math.max(limit, limit * 3));
	const nowMs = options.now?.() ?? Date.now();
	const shouldSearchRpcTypes = rpcTypes === null || rpcTypes.length > 0;
	// Also stop the optional channel when a required search branch fails first.
	const searchController = new AbortController();
	const searchSignal = context.signal
		? AbortSignal.any([context.signal, searchController.signal])
		: searchController.signal;

	// Every database read waits for the access checks. The query embedding needs
	// only the query text, so the semantic channel starts it now and overlaps
	// those round trips (audit 2026-10-17 S4).
	const authorizedActorId = authorizeOntologySearch(context, projectId);
	const semanticSearch = shouldSearchRpcTypes
		? searchSemanticForQuery({
				context: { ...context, signal: searchSignal },
				authorizedActorId,
				projectId,
				query,
				types: rpcTypes,
				limit: candidateLimit
			})
		: Promise.resolve<SemanticSearchResult>({ status: 'not_requested', rows: [] });
	// A cancelled turn can reject this channel while the access checks are still
	// pending; mark it handled now. Promise.all below still observes the outcome,
	// and on access failure the channel cancels its embedding without a read.
	semanticSearch.catch(() => undefined);
	const actorId = await authorizedActorId;

	// Task state never comes from query words (AGENTS.md no-regex rule): no
	// structured state/bucket argument exists, so tasks rank like any RPC row.
	const [rpcResults, semantic, eventResults] = await Promise.all([
		shouldSearchRpcTypes
			? (async () => {
					const { data, error } = await (context.client as any).rpc(
						'onto_search_entities',
						{
							p_actor_id: actorId,
							p_query: query,
							p_project_id: projectId ?? undefined,
							p_types: rpcTypes && rpcTypes.length > 0 ? rpcTypes : undefined,
							p_limit: candidateLimit
						}
					);
					if (error) throw new AgenticChatOntologySearchQueryError('rpc', error);
					return ((data as OntologySearchRow[] | null) ?? []).filter(Boolean);
				})()
			: Promise.resolve([]),
		semanticSearch,
		shouldSearchEvents
			? searchEventsForQuery({ context, projectId, query, limit: candidateLimit })
			: Promise.resolve([])
	]).finally(() => searchController.abort(new Error('Search finished')));
	context.signal?.throwIfAborted();
	const semanticResults = semantic.rows;

	const precisionCalibratedRpcResults = projectId
		? rpcResults
		: rpcResults.filter(
				(result) =>
					typeof result.score !== 'number' ||
					result.score >= WORKSPACE_TARGETED_LEXICAL_MIN_SCORE
			);
	const hybridRpcResults =
		semanticResults && semanticResults.length > 0
			? reciprocalRankFuseSearchRows([precisionCalibratedRpcResults, semanticResults])
			: precisionCalibratedRpcResults;

	const rawResults = dedupeSearchRows([...hybridRpcResults, ...eventResults]).filter(Boolean);
	const results = rawResults
		.map((result) => normalizeSearchResult(result))
		.map((result) => rankSearchResult(result, nowMs))
		.sort(
			(a, b) =>
				b.rank_score - a.rank_score ||
				b.score - a.score ||
				(a.title ?? '').localeCompare(b.title ?? '')
		)
		.slice(0, limit);
	const searchScope = projectId ? 'project' : 'all_projects';
	const maybeMore =
		rawResults.length > limit ||
		precisionCalibratedRpcResults.length >= candidateLimit ||
		(semanticResults?.length ?? 0) >= candidateLimit ||
		eventResults.length >= candidateLimit;

	return {
		query,
		search_scope: searchScope,
		project_id: projectId,
		total_returned: results.length,
		maybe_more: maybeMore,
		search_coverage: {
			lexical: shouldSearchRpcTypes ? 'complete' : 'not_requested',
			semantic: semantic.status
		},
		results,
		total: results.length,
		message:
			(searchScope === 'project'
				? `Found ${results.length} BuildOS matches in this project.`
				: `Found ${results.length} BuildOS matches across accessible projects.`) +
			(semantic.status === 'complete' || semantic.status === 'not_requested'
				? ''
				: ` Semantic search ${semantic.status === 'timed_out' ? 'timed out' : 'was unavailable'}; results may omit meaning-based matches. No matches does not establish absence.`)
	};
}

async function runAgenticSearch(
	context: AgenticChatSharedReadContextV1,
	args: SharedSearchAllProjectsArgs & { scope: 'all_projects' | 'project' }
): Promise<OntologySearchPayload & { materialized_tools: string[] }> {
	const query = prepareAgenticChatSearchTerm(args.query);
	if (!query) {
		throw new Error(
			args.scope === 'project'
				? 'Query is required for search_project'
				: 'Query is required for search_all_projects'
		);
	}
	if (args.scope === 'project' && !args.project_id) {
		throw new Error('project_id is required for search_project');
	}

	const requestedLimit =
		typeof args.limit === 'number' && Number.isFinite(args.limit) && args.limit > 0
			? args.limit
			: 10;
	const payload = await searchOntologyEntities(context, {
		query,
		project_id: args.project_id,
		types: normalizeAgenticSearchTypes(args.types),
		limit: Math.min(requestedLimit, 25)
	});
	return {
		query: payload.query,
		search_scope: payload.search_scope,
		project_id: payload.project_id,
		total_returned: payload.total_returned,
		maybe_more: payload.maybe_more,
		search_coverage: payload.search_coverage,
		results: payload.results,
		materialized_tools: inferMaterializedToolsFromEntityResults({ results: payload.results }),
		total: payload.total,
		message: payload.message
	};
}

export async function searchAllProjects(
	context: AgenticChatSharedReadContextV1,
	args: SharedSearchAllProjectsArgs
) {
	// Scoped to one project it is a project search, so it covers that project's parent too.
	if (args.project_id) return searchProject(context, { ...args, project_id: args.project_id });
	return runAgenticSearch(context, { ...args, scope: 'all_projects' });
}

/** Searches the project, and its parent project too when it has one (parent-project-search.ts). */
export async function searchProject(
	context: AgenticChatSharedReadContextV1,
	args: SharedSearchProjectArgs
) {
	return withParentProjectResults(
		context,
		args.project_id,
		() => runAgenticSearch(context, { ...args, scope: 'project' }),
		(parentId, limit, signal) =>
			runAgenticSearch(
				{ ...context, signal },
				{ ...args, project_id: parentId, limit, scope: 'project' }
			)
	);
}

export async function searchOntology(
	context: AgenticChatSharedReadContextV1,
	args: SharedSearchOntologyArgs
): Promise<OntologySearchPayload> {
	const query = prepareAgenticChatSearchTerm(args.query);
	if (!query) throw new Error('Query is required for search_ontology');
	const requestedLimit =
		typeof args.limit === 'number' && Number.isFinite(args.limit) && args.limit > 0
			? args.limit
			: 50;
	return searchOntologyEntities(context, {
		query,
		project_id: args.project_id,
		types: normalizeAgenticSearchTypes(args.types),
		limit: Math.min(requestedLimit, 50)
	});
}
