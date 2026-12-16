// packages/agentic-chat-runtime/src/tools/ontology-reads.ts
//
// Shared direct-Supabase read tools (Phase 4 Slice 18 S3-T4). These are the 18
// ontology read/search tools extracted from the legacy web
// apps/web/src/lib/services/agentic-chat/tools/core/executors/ontology-read-executor.ts
// as free functions over an injected context, so web (RLS user client) and the
// worker (service-role client + explicit actor scoping via the access port)
// produce byte-identical payloads. HTTP-hop tools (agentic search, detail GETs
// that funnel through web routes, doc-tree) intentionally stay on the web
// executor class until their routes' logic is ported in later tranches.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@buildos/shared-types';
import { normalizeTaskStateInput } from '@buildos/shared-agent-ops/ontology/task-state';
import { buildSearchFilter } from '@buildos/shared-agent-ops/utils/search-filter';
import {
	collectOutlineAnchors,
	extractOutline,
	type DocOutlineNode
} from '@buildos/shared-agent-ops/utils/document-outline';
import {
	DOCUMENT_INLINE_BODY_MAX_CHARS,
	DOCUMENT_SECTION_READ_BUDGET_CHARS,
	buildDocumentOutlinePage,
	buildDocumentSectionIndex,
	documentBodyText,
	documentSliceEnd,
	flattenOutlineNodes
} from '../loop/document-read-budget';
import { findInDocument } from '@buildos/shared-agent-ops/ontology/document-edits';
import { isTableTypeKey } from '@buildos/shared-agent-ops/tables';
import {
	AGENTIC_CHAT_NO_READABLE_PROJECTS_SENTINEL,
	readableProjectIdsFromSummaries,
	type AgenticChatToolAccessPortV1
} from './access-port';
import type { AgenticChatEmbeddingsPortV1 } from './embeddings-port';
import type { AgenticChatCalendarReadPortV1, AgenticChatEmailReadPortV1 } from './external-ports';
import { pickStartHereDocument } from './start-here-selector';
import { prepareAgenticChatSearchTerm } from './search-term';
import { normalizeAgenticChatProjectStateV1 } from '../loop/project-semantics';
import { projectHierarchyFieldsV1 } from '@buildos/shared-types';
import { loadProjectFamilyReadFields, loadProjectHierarchyIndex } from './project-hierarchy-reads';
import type { AgenticChatProposalCardContextV1 } from './proposal-reads';
import type { PdfPageVisionV1 } from './pdf-page-pictures';
import type { DocumentDrafterPortV1 } from './document-drafter';
import type { ArtifactWriterPortV1 } from './artifact-draft';
import type { DocumentDraftCheckerPortV1 } from './document-draft-checker';

// ============================================
// CONTEXT
// ============================================

/**
 * Host-injected context for the shared read tools: the Supabase client the
 * host reads with (web: RLS user client; worker: service-role client) plus the
 * access port that carries the host's actor/membership semantics. The optional
 * embeddings port powers semantic discovery (explore_project); hosts without
 * an embeddings provider leave it unset.
 *
 * `userId` is the host's trusted identity claim for the turn (web: the session
 * user; worker: the turn claim's userId). It is required because the worker
 * reads with a service-role client that has no RLS to fall back on, so every
 * external read (calendar, email) must authorize against it explicitly. It is
 * the auth user id, not the ontology actor id — `access.getActorId()` still
 * owns actor-scoped ontology reads.
 */
export type AgenticChatSharedReadContextV1 = {
	client: SupabaseClient<Database>;
	access: AgenticChatToolAccessPortV1;
	/** Trusted auth user id for the turn. */
	userId: string;
	/**
	 * The user's IANA civil timezone (`users.timezone`), or null when it is
	 * unknown/invalid — callers treat null as "fall back to UTC". Carried on the
	 * context so read results can render civil dates in the user's zone instead
	 * of reporting a stored instant as a UTC calendar day.
	 */
	timezone: string | null;
	/** Host cancellation/deadline, consumed by cancellable read implementations. */
	signal?: AbortSignal;
	embeddings?: AgenticChatEmbeddingsPortV1;
	/** Host adapter over Google Calendar reads; unset on hosts without calendar access. */
	calendar?: AgenticChatCalendarReadPortV1;
	/** Host adapter over Gmail reads; unset on hosts without email access. */
	email?: AgenticChatEmailReadPortV1;
	/**
	 * Looks at the saved picture of one PDF page and says what it shows (a paid vision
	 * call). Unset on hosts that cannot make it; a chart or scanned page then comes back
	 * with its text only and a note that its picture is unread.
	 */
	pdfPageVision?: PdfPageVisionV1;
	/**
	 * Drafts one document from its sources (a paid model call per document), for
	 * propose_document_changes. Unset on hosts that cannot make it; the tool then says
	 * drafting is unavailable instead of failing the turn.
	 */
	documentDrafter?: DocumentDrafterPortV1;
	/**
	 * Independent checkers for those drafts (a paid model call each, per rewritten document).
	 * With two or more, a draft that only takes lines out is rebuilt from the original with
	 * just the removals every checker backed up. With fewer, drafts go on the card unchecked.
	 */
	documentDraftCheckers?: readonly DocumentDraftCheckerPortV1[];
	/**
	 * Writes or edits one artifact page as plain text (a paid model call), for draft_artifact.
	 * Unset on hosts that cannot make it; the tool then says pages are unavailable instead of
	 * failing the turn.
	 */
	artifactWriter?: ArtifactWriterPortV1;
	/**
	 * The project the turn is focused on, from the host's trusted turn context
	 * (never a model argument). `scan_email_inbox` judges relevance against it
	 * when the model gives no `looking_for`.
	 */
	focusProjectId?: string | null;
	/**
	 * The chat this turn belongs to, from the host's trusted turn claim (never a model
	 * argument). `read_saved_text` reads only this chat's saved texts, for `userId`. The worker
	 * sets it; a host that leaves it unset gets a "not available in this chat" result.
	 */
	chatSessionId?: string;
	/**
	 * The proposal-card rail (tasker 122): the card id this call is persisted
	 * under, plus the duplicate-check starter. Only a host that renders and
	 * resolves cards sets it; the propose_* tools throw without it.
	 */
	proposal?: AgenticChatProposalCardContextV1;
};

// ============================================
// ARG TYPES (mirrors the legacy web executor args)
// ============================================

export interface SharedListOntoProjectsArgs {
	state_key?: string;
	type_key?: string;
	archived?: boolean;
	limit?: number;
}

export interface SharedSearchOntoProjectsArgs {
	query: string;
	/** @deprecated Legacy alias. Use query. */
	search?: string;
	state_key?: string;
	type_key?: string;
	archived?: boolean;
	limit?: number;
}

export interface SharedListOntoTasksArgs {
	project_id?: string;
	state_key?: string;
	archived?: boolean;
	limit?: number;
}

export interface SharedSearchOntoTasksArgs {
	query: string;
	/** @deprecated Legacy alias. Use query. */
	search?: string;
	project_id?: string;
	state_key?: string;
	archived?: boolean;
	limit?: number;
}

export interface SharedListOntoGoalsArgs {
	project_id?: string;
	archived?: boolean;
	limit?: number;
}

export interface SharedSearchOntoGoalsArgs {
	query: string;
	/** @deprecated Legacy alias. Use query. */
	search?: string;
	project_id?: string;
	archived?: boolean;
	limit?: number;
}

export interface SharedListOntoPlansArgs {
	project_id?: string;
	archived?: boolean;
	limit?: number;
}

export interface SharedSearchOntoPlansArgs {
	query: string;
	/** @deprecated Legacy alias. Use query. */
	search?: string;
	project_id?: string;
	archived?: boolean;
	limit?: number;
}

export interface SharedListOntoDocumentsArgs {
	project_id?: string;
	type_key?: string;
	state_key?: string;
	archived?: boolean;
	limit?: number;
}

export interface SharedSearchOntoDocumentsArgs {
	query: string;
	/** @deprecated Legacy alias. Use query. */
	search?: string;
	project_id?: string;
	type_key?: string;
	state_key?: string;
	archived?: boolean;
	limit?: number;
}

export interface SharedListOntoMilestonesArgs {
	project_id?: string;
	state_key?: string;
	archived?: boolean;
	limit?: number;
}

export interface SharedSearchOntoMilestonesArgs {
	query: string;
	/** @deprecated Legacy alias. Use query. */
	search?: string;
	project_id?: string;
	state_key?: string;
	archived?: boolean;
	limit?: number;
}

export interface SharedListOntoRisksArgs {
	project_id?: string;
	state_key?: string;
	impact?: string;
	archived?: boolean;
	limit?: number;
}

export interface SharedSearchOntoRisksArgs {
	query: string;
	/** @deprecated Legacy alias. Use query. */
	search?: string;
	project_id?: string;
	state_key?: string;
	impact?: string;
	archived?: boolean;
	limit?: number;
}

export interface SharedGetOntoProjectDetailsArgs {
	project_id: string;
}

export interface SharedGetOntoDocumentDetailsArgs {
	document_id: string;
}

export interface SharedGetDocumentOutlineArgs {
	document_id: string;
	/** Optional literal text to find; matching lines come back verbatim for an edit's old_text. */
	find?: string;
	/** Heading index to continue a long outline from (a previous `next_offset`). */
	offset?: number;
}

export interface SharedReadDocumentSectionArgs {
	document_id: string;
	/**
	 * Heading anchors (slugs) to read in one call, in order. Omitted or empty
	 * reads the whole body from `offset`.
	 */
	anchors?: string[];
	/** @deprecated Single-anchor form, kept for older calls; same as `anchors: [anchor]`. */
	anchor?: string;
	/** Character offset into the requested text, to continue a truncated read. */
	offset?: number;
}

// ============================================
// SEARCH-TERM HELPERS (transcribed from the legacy web BaseExecutor;
// the web class keeps its own copies for the executors that stay web-side)
// ============================================

function normalizeProjectState(state?: string | null): string | undefined {
	return normalizeAgenticChatProjectStateV1(state) ?? undefined;
}

function resolveSearchTerm(args: { query?: string; search?: string }): string {
	return prepareAgenticChatSearchTerm(args.query ?? args.search);
}

// These are explicit operators in the model-authored query syntax, not English conjunctions.
const SEARCH_OR_OPERATOR = /\s+OR\s+|\s*\|\s*/;

function hasExplicitSearchOr(term: string): boolean {
	return SEARCH_OR_OPERATOR.test(term);
}

function expandBooleanSearchTerms(term: string): string[] {
	const normalized = term.trim();
	if (!normalized) return [];

	const hasExplicitOr = hasExplicitSearchOr(normalized);
	if (!hasExplicitOr) {
		return [normalized];
	}

	return Array.from(
		new Set(
			normalized
				.split(SEARCH_OR_OPERATOR)
				.map((part) => prepareAgenticChatSearchTerm(part))
				.filter(Boolean)
		)
	).slice(0, 12);
}

function buildMultiTermSearchFilter(term: string, fields: string[]): string | null {
	const filters = expandBooleanSearchTerms(term)
		.map((part) => buildSearchFilter(part, fields))
		.filter((filter): filter is string => Boolean(filter));

	return filters.length > 0 ? filters.join(',') : null;
}

// Very common English words that, when AND-ed across tokens, would only hurt
// recall (Postgres full-text strips these too). Kept tiny and conservative.
const SEARCH_STOPWORDS = new Set([
	'a',
	'an',
	'and',
	'are',
	'as',
	'at',
	'be',
	'by',
	'for',
	'from',
	'in',
	'is',
	'it',
	'me',
	'my',
	'of',
	'on',
	'or',
	'the',
	'to',
	'with'
]);

/**
 * Split a plain (non-boolean) query into significant tokens for AND matching.
 * Drops stopwords and single characters; de-dupes; caps the token count.
 */
function tokenizeForKeywordSearch(term: string): string[] {
	return Array.from(
		new Set(
			term
				.split(/\s+/)
				.map((part) => prepareAgenticChatSearchTerm(part))
				.filter((part) => part.length >= 2 && !SEARCH_STOPWORDS.has(part.toLowerCase()))
		)
	).slice(0, 12);
}

/**
 * Apply keyword matching to a Supabase query so multi-word phrases match
 * regardless of word order. ILIKE `%a b c%` only matches the contiguous
 * phrase, so "ideas for blog posts" would miss a task titled "blog post
 * ideas". Instead:
 *   - Explicit boolean queries ("blog OR instagram", "a|b") keep OR semantics:
 *     any alternative may match any field.
 *   - Plain queries require every significant token to appear in some field
 *     (AND across tokens, OR across fields) — chaining multiple `.or()` calls,
 *     which PostgREST combines with AND.
 */
export function applyKeywordSearch<Q>(query: Q, term: string, fields: string[]): Q {
	const normalized = term.trim();
	if (!normalized) return query;

	const hasExplicitOr = hasExplicitSearchOr(normalized);
	if (hasExplicitOr) {
		const filter = buildMultiTermSearchFilter(normalized, fields);
		return filter ? (query as any).or(filter) : query;
	}

	const tokens = tokenizeForKeywordSearch(normalized);
	if (tokens.length === 0) {
		const filter = buildSearchFilter(normalized, fields);
		return filter ? (query as any).or(filter) : query;
	}

	let next = query;
	for (const token of tokens) {
		const filter = buildSearchFilter(token, fields);
		if (filter) next = (next as any).or(filter);
	}
	return next;
}

/**
 * In-memory counterpart of applyKeywordSearch for the project-summary search
 * (project access is resolved by loading accessible summaries, so matching is
 * done in JS rather than SQL). Same semantics: OR across explicit alternatives,
 * otherwise every token must appear somewhere in the combined fields.
 */
function matchesKeywordSearch(
	haystackParts: Array<string | null | undefined>,
	term: string
): boolean {
	const haystack = haystackParts
		.map((part) => (typeof part === 'string' ? part.toLowerCase() : ''))
		.join(' ');
	if (!haystack.trim()) return false;

	const normalized = term.trim();
	const hasExplicitOr = hasExplicitSearchOr(normalized);
	if (hasExplicitOr) {
		const alternatives = expandBooleanSearchTerms(normalized).map((part) => part.toLowerCase());
		return alternatives.some((alt) => alt && haystack.includes(alt));
	}

	const tokens = tokenizeForKeywordSearch(normalized);
	if (tokens.length === 0) {
		return haystack.includes(normalized.toLowerCase());
	}
	return tokens.every((token) => haystack.includes(token.toLowerCase()));
}

function isPlainSearchTermTooBroad(term: string): boolean {
	const normalized = term.trim();
	if (!normalized) return true;
	const hasExplicitOr = hasExplicitSearchOr(normalized);
	if (hasExplicitOr) return false;
	return tokenizeForKeywordSearch(normalized).length === 0;
}

// ============================================
// QUERY / PAYLOAD HELPERS
// ============================================

const INTERNAL_PAYLOAD_KEYS = new Set(['search_vector']);

export function stripInternalPayloadFields<T>(value: T): T {
	if (Array.isArray(value)) {
		return value.map((item) => stripInternalPayloadFields(item)) as T;
	}

	if (!value || typeof value !== 'object') {
		return value;
	}

	const output: Record<string, unknown> = {};
	let changed = false;

	for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
		if (INTERNAL_PAYLOAD_KEYS.has(key)) {
			changed = true;
			continue;
		}

		const sanitized = stripInternalPayloadFields(raw);
		output[key] = sanitized;
		if (sanitized !== raw) {
			changed = true;
		}
	}

	return changed ? (output as T) : value;
}

/**
 * Apply project-scope filters to a Postgrest query.
 *
 * The result is wrapped in `{ q }` because Postgrest builders are thenables
 * (their `.then()` triggers the HTTP request). Returning the builder directly
 * from an `async` function would let JavaScript's Promise resolution adopt the
 * thenable, executing the query and yielding `{ data, error }` to the caller —
 * then any subsequent `.limit()` / `.eq()` chain would explode with
 * `t.limit is not a function`. The wrapper prevents that adoption.
 */
async function scopeEntityQueryToReadableProject(
	context: AgenticChatSharedReadContextV1,
	query: any,
	projectId?: string | null
): Promise<{ q: any }> {
	const normalizedProjectId =
		typeof projectId === 'string' && projectId.trim().length > 0 ? projectId.trim() : null;

	if (normalizedProjectId) {
		await context.access.assertProjectAccess(normalizedProjectId, 'read');
		return { q: query.eq('project_id', normalizedProjectId) };
	}

	const summaries = await context.access.resolveProjectSummaries();
	const readableProjectIds = readableProjectIdsFromSummaries(summaries);

	if (readableProjectIds.length === 0) {
		return { q: query.eq('project_id', AGENTIC_CHAT_NO_READABLE_PROJECTS_SENTINEL) };
	}

	return { q: query.in('project_id', readableProjectIds) };
}

// An archived task has deleted_at and archived_at set together (20260924190350;
// connector archives since tasker 113), so its archive read ignores deleted_at.
// Every other entity archives with archived_at alone.
function applyArchivedReadFilter(query: any, args: { archived?: boolean }, entity?: 'task'): any {
	if (args.archived === true && entity === 'task') {
		return query.not('archived_at', 'is', null);
	}
	const withoutDeleted = query.is('deleted_at', null);
	return args.archived === true
		? withoutDeleted.not('archived_at', 'is', null)
		: withoutDeleted.is('archived_at', null);
}

// Archived rows keep the state_key they had when archived ("todo", "active"), so an unmarked
// archived row reads as live work. Mark rows and the message so the model cannot mix them up.
function markArchivedRows<T>(rows: T[], args: { archived?: boolean }): T[] {
	return args.archived === true ? rows.map((row) => ({ ...row, archived: true })) : rows;
}

function archivedReadNote(args: { archived?: boolean }): string {
	return args.archived === true
		? ' These are ARCHIVED records, not active work; state_key is their state when archived.'
		: '';
}

function getCountedRows<T>(result: { data?: T[] | null }): T[] {
	return Array.isArray(result.data) ? result.data : [];
}

function getResultCount(result: { data?: unknown[] | null; count?: number | null }): number {
	return typeof result.count === 'number' ? result.count : (result.data?.length ?? 0);
}

function throwFirstQueryError(results: Array<{ label: string; error?: unknown }>): void {
	const failed = results.find((result) => result.error);
	if (!failed) return;
	const error =
		failed.error instanceof Error ? failed.error : new Error(`Failed to load ${failed.label}`);
	throw error;
}

export function buildDetailNotFoundPayload(
	args: {
		entityType: string;
		idKey: string;
		id: string;
		searchTool?: string;
		listTool?: string;
	},
	options: { reason?: string } = {}
): Record<string, any> {
	const entityLabel = args.entityType[0]?.toUpperCase() + args.entityType.slice(1);
	const recoveryTools = [args.listTool, args.searchTool].filter(Boolean).join(' or ');
	const recoveryMessage = recoveryTools
		? ` Use ${recoveryTools} to find a current ${args.entityType}.`
		: '';
	const reason =
		options.reason ??
		`${entityLabel} not found. The ${args.entityType} may have been deleted, archived, inaccessible, or the ID may be stale.`;

	return {
		status: 'not_found',
		found: false,
		[args.idKey]: args.id,
		[args.entityType]: null,
		message: `${reason}${recoveryMessage}`
	};
}

function summarizeDocumentForList(document: Record<string, any>): Record<string, any> {
	const outline =
		document.markdown_outline && typeof document.markdown_outline === 'object'
			? document.markdown_outline
			: null;
	const contentLength =
		typeof document.content_length === 'number' ? document.content_length : null;

	return {
		id: typeof document.id === 'string' ? document.id : null,
		project_id: typeof document.project_id === 'string' ? document.project_id : null,
		title: typeof document.title === 'string' ? document.title : null,
		type_key: typeof document.type_key === 'string' ? document.type_key : null,
		state_key: typeof document.state_key === 'string' ? document.state_key : null,
		description: typeof document.description === 'string' ? document.description : null,
		created_at: typeof document.created_at === 'string' ? document.created_at : null,
		updated_at: typeof document.updated_at === 'string' ? document.updated_at : null,
		content_length: contentLength,
		markdown_outline: outline
	};
}

async function loadAccessibleProjectSummaries(
	context: AgenticChatSharedReadContextV1
): Promise<any[]> {
	const summaries = await context.access.resolveProjectSummaries();
	// Tasker 122: `parent` / `sub_project_count`, under the accessible-set rule.
	// Null on any failure, which leaves the summaries exactly as before.
	const hierarchy = await loadProjectHierarchyIndex(context, summaries);
	return summaries
		.map((project: any) => ({
			id: project.id,
			name: project.name,
			...projectHierarchyFieldsV1(hierarchy, project.id),
			description: project.description,
			type_key: project.type_key,
			state_key: project.state_key,
			props: project.props,
			facet_context: project.facet_context,
			facet_scale: project.facet_scale,
			facet_stage: project.facet_stage,
			created_at: project.created_at,
			updated_at: project.updated_at,
			access_role: project.access_role,
			access_level: project.access_level,
			is_shared: project.is_shared,
			task_count: project.task_count,
			goal_count: project.goal_count,
			plan_count: project.plan_count,
			document_count: project.document_count,
			next_step_short: project.next_step_short,
			next_step_long: project.next_step_long,
			next_step_source: project.next_step_source,
			next_step_updated_at: project.next_step_updated_at
		}))
		.sort((a, b) => {
			const aTime = Date.parse(a.updated_at ?? a.created_at ?? '');
			const bTime = Date.parse(b.updated_at ?? b.created_at ?? '');
			return (Number.isFinite(bTime) ? bTime : 0) - (Number.isFinite(aTime) ? aTime : 0);
		});
}

async function loadCompactProjectDetails(
	context: AgenticChatSharedReadContextV1,
	projectId: string
): Promise<Record<string, any> | null> {
	await context.access.assertProjectAccess(projectId, 'read');
	const supabase = context.client as any;

	const [
		projectResult,
		goalsResult,
		requirementsResult,
		plansResult,
		tasksResult,
		documentsResult,
		milestonesResult,
		risksResult,
		contextDocResult,
		familyFields
	] = await Promise.all([
		supabase
			.from('onto_projects')
			.select(
				'id, name, description, type_key, state_key, created_at, updated_at, next_step_short, next_step_long'
			)
			.eq('id', projectId)
			.is('deleted_at', null)
			.maybeSingle(),
		supabase
			.from('onto_goals')
			.select(
				'id, project_id, name, description, type_key, state_key, target_date, completed_at, updated_at',
				{ count: 'exact' }
			)
			.eq('project_id', projectId)
			.is('deleted_at', null)
			.is('archived_at', null)
			.order('updated_at', { ascending: false })
			.limit(8),
		supabase
			.from('onto_requirements')
			.select('id, project_id, text, type_key, priority, created_at, updated_at', {
				count: 'exact'
			})
			.eq('project_id', projectId)
			.is('deleted_at', null)
			.order('priority', { ascending: false, nullsFirst: false })
			.order('updated_at', { ascending: false, nullsFirst: false })
			.limit(8),
		supabase
			.from('onto_plans')
			.select('id, project_id, name, description, type_key, state_key, updated_at', {
				count: 'exact'
			})
			.eq('project_id', projectId)
			.is('deleted_at', null)
			.is('archived_at', null)
			.order('updated_at', { ascending: false })
			.limit(8),
		supabase
			.from('onto_tasks')
			.select(
				'id, project_id, title, description, type_key, state_key, priority, due_at, completed_at, updated_at, archived_at',
				{ count: 'exact' }
			)
			.eq('project_id', projectId)
			.is('deleted_at', null)
			.is('archived_at', null)
			.order('updated_at', { ascending: false })
			.limit(12),
		supabase
			.from('onto_documents')
			.select(
				'id, project_id, title, description, type_key, state_key, created_at, updated_at, archived_at',
				{ count: 'exact' }
			)
			.eq('project_id', projectId)
			.is('deleted_at', null)
			.is('archived_at', null)
			.order('updated_at', { ascending: false })
			.limit(12),
		supabase
			.from('onto_milestones')
			.select(
				'id, project_id, title, description, type_key, state_key, due_at, completed_at, updated_at',
				{ count: 'exact' }
			)
			.eq('project_id', projectId)
			.is('deleted_at', null)
			.is('archived_at', null)
			.order('due_at', { ascending: true, nullsFirst: false })
			.limit(8),
		supabase
			.from('onto_risks')
			.select('id, project_id, title, type_key, state_key, impact, probability, updated_at', {
				count: 'exact'
			})
			.eq('project_id', projectId)
			.is('deleted_at', null)
			.is('archived_at', null)
			.order('updated_at', { ascending: false })
			.limit(8),
		supabase
			.from('onto_documents')
			.select(
				'id, project_id, title, description, type_key, state_key, props, created_at, updated_at, archived_at'
			)
			.eq('project_id', projectId)
			.eq('type_key', 'document.context.project')
			.is('deleted_at', null)
			.is('archived_at', null)
			.order('updated_at', { ascending: false })
			.limit(20),
		// Tasker 122: parent and readable sub-projects; never fails the read.
		loadProjectFamilyReadFields(context, projectId)
	]);

	throwFirstQueryError([
		{ label: 'project', error: projectResult.error },
		{ label: 'goals', error: goalsResult.error },
		{ label: 'requirements', error: requirementsResult.error },
		{ label: 'plans', error: plansResult.error },
		{ label: 'tasks', error: tasksResult.error },
		{ label: 'documents', error: documentsResult.error },
		{ label: 'milestones', error: milestonesResult.error },
		{ label: 'risks', error: risksResult.error },
		{ label: 'context document', error: contextDocResult.error }
	]);

	const project = projectResult.data;
	if (!project) {
		return null;
	}

	const contextDocumentRaw = contextDocResult.data ?? null;
	const contextDocument = Array.isArray(contextDocumentRaw)
		? pickStartHereDocument(contextDocumentRaw)
		: contextDocumentRaw;

	return stripInternalPayloadFields({
		project: { ...project, ...familyFields },
		counts: {
			goals: getResultCount(goalsResult),
			requirements: getResultCount(requirementsResult),
			plans: getResultCount(plansResult),
			tasks: getResultCount(tasksResult),
			documents: getResultCount(documentsResult),
			milestones: getResultCount(milestonesResult),
			risks: getResultCount(risksResult)
		},
		limits: {
			goals: 8,
			requirements: 8,
			plans: 8,
			tasks: 12,
			documents: 12,
			milestones: 8,
			risks: 8
		},
		goals: getCountedRows(goalsResult),
		requirements: getCountedRows(requirementsResult),
		plans: getCountedRows(plansResult),
		tasks: getCountedRows(tasksResult),
		documents: getCountedRows(documentsResult),
		milestones: getCountedRows(milestonesResult),
		risks: getCountedRows(risksResult),
		context_document: contextDocument,
		source: 'compact_agent_project_context'
	});
}

async function loadAgentDocumentDetails(
	context: AgenticChatSharedReadContextV1,
	documentId: string
): Promise<Record<string, any> | null> {
	const supabase = context.client as any;

	// SECURITY (S3 extraction map, correction 2): resolve the document's project
	// and assert access BEFORE fetching the full body, so a service-role host
	// never pulls content the actor cannot read. The legacy web executor fetched
	// the body first and only then checked access (harmless under RLS, fail-open
	// under a service-role client).
	const { data: documentRef, error: refError } = await supabase
		.from('onto_documents')
		.select('id, project_id')
		.eq('id', documentId)
		.is('deleted_at', null)
		.maybeSingle();

	if (refError) throw refError;
	if (!documentRef) return null;

	await context.access.assertProjectAccess(documentRef.project_id, 'read');

	const { data: document, error } = await supabase
		.from('onto_documents')
		.select(
			'id, project_id, title, description, type_key, state_key, content, props, children, created_at, updated_at, archived_at'
		)
		.eq('id', documentId)
		// Fenced to the checked project: a move between the two reads finds nothing.
		.eq('project_id', documentRef.project_id)
		.is('deleted_at', null)
		.maybeSingle();

	if (error) throw error;
	if (!document) return null;

	return stripInternalPayloadFields({
		document: withoutMirroredBody(document),
		source: 'agent_document_detail_projection'
	});
}

/**
 * `props.body_markdown` is a legacy mirror of `content` (479 of 628 live documents carry it,
 * prod 2026-11-13). When `content` holds the body, the mirror only doubles the stored and
 * streamed result, so it is dropped; a row whose body lives only in props keeps it.
 */
function withoutMirroredBody(document: Record<string, any>): Record<string, any> {
	const props = document.props;
	if (
		typeof document.content !== 'string' ||
		!props ||
		typeof props !== 'object' ||
		Array.isArray(props) ||
		!('body_markdown' in props)
	) {
		return document;
	}
	const { body_markdown: _mirror, ...rest } = props as Record<string, unknown>;
	return { ...document, props: rest };
}

// ============================================
// LIST OPERATIONS
// ============================================

export async function listOntoProjects(
	context: AgenticChatSharedReadContextV1,
	args: SharedListOntoProjectsArgs
): Promise<{
	projects: any[];
	total: number;
	message: string;
}> {
	let projects = await loadAccessibleProjectSummaries(context);
	const normalizedState = normalizeProjectState(args.state_key);
	if (normalizedState) {
		projects = projects.filter((project) => project.state_key === normalizedState);
	} else {
		projects = projects.filter((project) => project.state_key !== 'paused');
	}

	if (args.type_key) {
		projects = projects.filter((project) => project.type_key === args.type_key);
	}

	const limit = Math.min(args.limit ?? 20, 50);
	const limited = projects.slice(0, limit);

	return {
		projects: limited,
		total: projects.length,
		message: `Found ${limited.length} ontology projects. Use get_onto_project_details for full context.`
	};
}

export async function listOntoTasks(
	context: AgenticChatSharedReadContextV1,
	args: SharedListOntoTasksArgs
): Promise<{
	tasks: any[];
	total: number;
	message: string;
}> {
	let query = (context.client as any)
		.from('onto_tasks')
		.select(
			`
				id,
				project_id,
				title,
				description,
				type_key,
				state_key,
				priority,
				start_at,
				due_at,
				completed_at,
				props,
				project:onto_projects(name)
			`,
			{ count: 'exact' }
		)
		.order('updated_at', { ascending: false });

	query = applyArchivedReadFilter(query, args, 'task');
	({ q: query } = await scopeEntityQueryToReadableProject(context, query, args.project_id));

	const normalizedState = normalizeTaskStateInput(args.state_key);
	if (normalizedState) {
		query = query.eq('state_key', normalizedState);
	}

	const limit = Math.min(args.limit ?? 20, 50);
	query = query.limit(limit);

	const { data, count, error } = await query;
	if (error) throw error;

	const normalized = (data ?? []).map((task: any) => {
		const projectName = Array.isArray(task.project)
			? task.project[0]?.name
			: task.project?.name;
		const { project, ...rest } = task;
		return {
			...rest,
			project_name: projectName ?? null
		};
	});

	return {
		tasks: markArchivedRows(normalized, args),
		total: count ?? normalized.length,
		message: `Found ${normalized.length} ontology tasks.${archivedReadNote(args)}`
	};
}

export async function listOntoGoals(
	context: AgenticChatSharedReadContextV1,
	args: SharedListOntoGoalsArgs
): Promise<{
	goals: any[];
	total: number;
	message: string;
}> {
	let query = (context.client as any)
		.from('onto_goals')
		.select(
			'id, project_id, name, type_key, description, target_date, state_key, props, created_at, updated_at',
			{ count: 'exact' }
		)
		.order('created_at', { ascending: false });

	query = applyArchivedReadFilter(query, args);
	({ q: query } = await scopeEntityQueryToReadableProject(context, query, args.project_id));

	const limit = Math.min(args.limit ?? 20, 50);
	query = query.limit(limit);

	const { data, count, error } = await query;
	if (error) throw error;

	return {
		goals: markArchivedRows(data ?? [], args),
		total: count ?? data?.length ?? 0,
		message: `Found ${data?.length ?? 0} ontology goals.${archivedReadNote(args)}`
	};
}

export async function listOntoPlans(
	context: AgenticChatSharedReadContextV1,
	args: SharedListOntoPlansArgs
): Promise<{
	plans: any[];
	total: number;
	message: string;
}> {
	let query = (context.client as any)
		.from('onto_plans')
		.select(
			'id, project_id, name, state_key, type_key, description, props, created_at, updated_at',
			{
				count: 'exact'
			}
		)
		.order('updated_at', { ascending: false });

	query = applyArchivedReadFilter(query, args);
	({ q: query } = await scopeEntityQueryToReadableProject(context, query, args.project_id));

	const limit = Math.min(args.limit ?? 20, 50);
	query = query.limit(limit);

	const { data, count, error } = await query;
	if (error) throw error;

	return {
		plans: markArchivedRows(data ?? [], args),
		total: count ?? data?.length ?? 0,
		message: `Found ${data?.length ?? 0} ontology plans.${archivedReadNote(args)}`
	};
}

export async function listOntoDocuments(
	context: AgenticChatSharedReadContextV1,
	args: SharedListOntoDocumentsArgs
): Promise<{
	documents: any[];
	total: number;
	message: string;
}> {
	let query = (context.client as any)
		.from('onto_documents')
		.select('id, project_id, title, type_key, state_key, description, created_at, updated_at', {
			count: 'exact'
		})
		.order('updated_at', { ascending: false });

	query = applyArchivedReadFilter(query, args);
	({ q: query } = await scopeEntityQueryToReadableProject(context, query, args.project_id));

	if (args.type_key) {
		query = query.eq('type_key', args.type_key);
	}

	if (args.state_key) {
		query = query.eq('state_key', args.state_key);
	}

	const limit = Math.min(args.limit ?? 20, 50);
	query = query.limit(limit);

	const { data, count, error } = await query;
	if (error) throw error;
	const documents = (data ?? []).map((document: any) => summarizeDocumentForList(document));

	return {
		documents: markArchivedRows(documents, args),
		total: count ?? documents.length,
		message: `Found ${documents.length} ontology documents. Use get_onto_document_details for full document content.${archivedReadNote(args)}`
	};
}

export async function listOntoMilestones(
	context: AgenticChatSharedReadContextV1,
	args: SharedListOntoMilestonesArgs
): Promise<{
	milestones: any[];
	total: number;
	message: string;
}> {
	let query = (context.client as any)
		.from('onto_milestones')
		.select(
			'id, project_id, title, due_at, state_key, description, type_key, props, created_at, updated_at',
			{ count: 'exact' }
		)
		.order('due_at', { ascending: true, nullsFirst: true });

	query = applyArchivedReadFilter(query, args);
	({ q: query } = await scopeEntityQueryToReadableProject(context, query, args.project_id));

	if (args.state_key) {
		query = query.eq('state_key', args.state_key);
	}

	const limit = Math.min(args.limit ?? 20, 50);
	query = query.limit(limit);

	const { data, count, error } = await query;
	if (error) throw error;

	return {
		milestones: markArchivedRows(data ?? [], args),
		total: count ?? data?.length ?? 0,
		message: `Found ${data?.length ?? 0} ontology milestones.${archivedReadNote(args)}`
	};
}

export async function listOntoRisks(
	context: AgenticChatSharedReadContextV1,
	args: SharedListOntoRisksArgs
): Promise<{
	risks: any[];
	total: number;
	message: string;
}> {
	let query = (context.client as any)
		.from('onto_risks')
		.select(
			'id, project_id, title, impact, probability, state_key, content, type_key, props, created_at, updated_at',
			{ count: 'exact' }
		)
		.order('updated_at', { ascending: false });

	query = applyArchivedReadFilter(query, args);
	({ q: query } = await scopeEntityQueryToReadableProject(context, query, args.project_id));

	if (args.state_key) {
		query = query.eq('state_key', args.state_key);
	}

	if (args.impact) {
		query = query.eq('impact', args.impact);
	}

	const limit = Math.min(args.limit ?? 20, 50);
	query = query.limit(limit);

	const { data, count, error } = await query;
	if (error) throw error;

	return {
		risks: markArchivedRows(data ?? [], args),
		total: count ?? data?.length ?? 0,
		message: `Found ${data?.length ?? 0} ontology risks.${archivedReadNote(args)}`
	};
}

// ============================================
// SEARCH OPERATIONS
// ============================================

export async function searchOntoProjects(
	context: AgenticChatSharedReadContextV1,
	args: SharedSearchOntoProjectsArgs
): Promise<{
	projects: any[];
	total: number;
	message: string;
	rejected_query?: boolean;
	materialized_tools?: string[];
}> {
	const searchTerm = resolveSearchTerm(args);
	if (!searchTerm) {
		throw new Error('Search term is required for search_onto_projects');
	}
	if (isPlainSearchTermTooBroad(searchTerm)) {
		return {
			projects: [],
			total: 0,
			rejected_query: true,
			materialized_tools: ['get_workspace_overview'],
			message: `Project search query "${searchTerm}" is too broad. Use get_workspace_overview for project inventory/status, or search with a specific project keyword of at least two non-stopword characters.`
		};
	}

	let projects = (await loadAccessibleProjectSummaries(context)).filter((project) =>
		matchesKeywordSearch([project.name, project.description], searchTerm)
	);

	if (args.state_key) {
		projects = projects.filter((project) => project.state_key === args.state_key);
	} else {
		projects = projects.filter((project) => project.state_key !== 'paused');
	}

	if (args.type_key) {
		projects = projects.filter((project) => project.type_key === args.type_key);
	}

	const limit = Math.min(args.limit ?? 10, 30);
	const limited = projects.slice(0, limit);

	return {
		projects: limited,
		total: projects.length,
		message: `Found ${limited.length} projects matching "${searchTerm}".`
	};
}

export async function searchOntoTasks(
	context: AgenticChatSharedReadContextV1,
	args: SharedSearchOntoTasksArgs
): Promise<{
	tasks: any[];
	total: number;
	message: string;
}> {
	const searchTerm = resolveSearchTerm(args);
	if (!searchTerm) {
		throw new Error('Search term is required for search_onto_tasks');
	}

	let query = (context.client as any)
		.from('onto_tasks')
		.select(
			`
				id,
				project_id,
				title,
				description,
				type_key,
				state_key,
				priority,
				start_at,
				due_at,
				completed_at,
				props,
				project:onto_projects(name)
			`,
			{ count: 'exact' }
		)
		.order('updated_at', { ascending: false });

	query = applyKeywordSearch(query, searchTerm, ['title', 'description']);

	query = applyArchivedReadFilter(query, args, 'task');
	({ q: query } = await scopeEntityQueryToReadableProject(context, query, args.project_id));

	const normalizedState = normalizeTaskStateInput(args.state_key);
	if (normalizedState) {
		query = query.eq('state_key', normalizedState);
	}

	const limit = Math.min(args.limit ?? 20, 50);
	query = query.limit(limit);

	const { data, count, error } = await query;
	if (error) throw error;

	const normalized = (data ?? []).map((task: any) => {
		const projectName = Array.isArray(task.project)
			? task.project[0]?.name
			: task.project?.name;
		const { project, ...rest } = task;
		return {
			...rest,
			project_name: projectName ?? null
		};
	});

	return {
		tasks: markArchivedRows(normalized, args),
		total: count ?? normalized.length,
		message: `Found ${normalized.length} tasks matching "${searchTerm}".${archivedReadNote(args)}`
	};
}

export async function searchOntoGoals(
	context: AgenticChatSharedReadContextV1,
	args: SharedSearchOntoGoalsArgs
): Promise<{
	goals: any[];
	total: number;
	message: string;
}> {
	const searchTerm = resolveSearchTerm(args);
	if (!searchTerm) {
		throw new Error('Search term is required for search_onto_goals');
	}

	let query = (context.client as any)
		.from('onto_goals')
		.select(
			'id, project_id, name, type_key, description, target_date, state_key, props, created_at, updated_at',
			{ count: 'exact' }
		)
		.order('updated_at', { ascending: false });

	query = applyKeywordSearch(query, searchTerm, ['name', 'description']);

	query = applyArchivedReadFilter(query, args);
	({ q: query } = await scopeEntityQueryToReadableProject(context, query, args.project_id));

	const limit = Math.min(args.limit ?? 20, 50);
	query = query.limit(limit);

	const { data, count, error } = await query;
	if (error) throw error;

	return {
		goals: markArchivedRows(data ?? [], args),
		total: count ?? data?.length ?? 0,
		message: `Found ${data?.length ?? 0} goals matching "${searchTerm}".${archivedReadNote(args)}`
	};
}

export async function searchOntoPlans(
	context: AgenticChatSharedReadContextV1,
	args: SharedSearchOntoPlansArgs
): Promise<{
	plans: any[];
	total: number;
	message: string;
}> {
	const searchTerm = resolveSearchTerm(args);
	if (!searchTerm) {
		throw new Error('Search term is required for search_onto_plans');
	}

	let query = (context.client as any)
		.from('onto_plans')
		.select(
			'id, project_id, name, state_key, type_key, description, props, created_at, updated_at',
			{ count: 'exact' }
		)
		.order('updated_at', { ascending: false });

	query = applyKeywordSearch(query, searchTerm, ['name', 'description']);

	query = applyArchivedReadFilter(query, args);
	({ q: query } = await scopeEntityQueryToReadableProject(context, query, args.project_id));

	const limit = Math.min(args.limit ?? 20, 50);
	query = query.limit(limit);

	const { data, count, error } = await query;
	if (error) throw error;

	return {
		plans: markArchivedRows(data ?? [], args),
		total: count ?? data?.length ?? 0,
		message: `Found ${data?.length ?? 0} plans matching "${searchTerm}".${archivedReadNote(args)}`
	};
}

export async function searchOntoDocuments(
	context: AgenticChatSharedReadContextV1,
	args: SharedSearchOntoDocumentsArgs
): Promise<{
	documents: any[];
	total: number;
	message: string;
}> {
	const searchTerm = resolveSearchTerm(args);
	if (!searchTerm) {
		throw new Error('Search term is required for search_onto_documents');
	}

	let query = (context.client as any)
		.from('onto_documents')
		.select('id, project_id, title, type_key, state_key, description, created_at, updated_at', {
			count: 'exact'
		})
		.order('updated_at', { ascending: false });

	// Match title, description, and body content (the body is matched but not
	// selected, so large documents are still summarized for the list payload).
	query = applyKeywordSearch(query, searchTerm, ['title', 'description', 'content']);

	query = applyArchivedReadFilter(query, args);
	({ q: query } = await scopeEntityQueryToReadableProject(context, query, args.project_id));

	if (args.type_key) {
		query = query.eq('type_key', args.type_key);
	}

	if (args.state_key) {
		query = query.eq('state_key', args.state_key);
	}

	const limit = Math.min(args.limit ?? 20, 50);
	query = query.limit(limit);

	const { data, count, error } = await query;
	if (error) throw error;
	const documents = (data ?? []).map((document: any) => summarizeDocumentForList(document));

	return {
		documents: markArchivedRows(documents, args),
		total: count ?? documents.length,
		message: `Found ${documents.length} documents matching "${searchTerm}". Use get_onto_document_details for full document content.${archivedReadNote(args)}`
	};
}

export async function searchOntoMilestones(
	context: AgenticChatSharedReadContextV1,
	args: SharedSearchOntoMilestonesArgs
): Promise<{
	milestones: any[];
	total: number;
	message: string;
}> {
	const searchTerm = resolveSearchTerm(args);
	if (!searchTerm) {
		throw new Error('Search term is required for search_onto_milestones');
	}

	let query = (context.client as any)
		.from('onto_milestones')
		.select(
			'id, project_id, title, due_at, state_key, description, type_key, props, created_at, updated_at',
			{ count: 'exact' }
		)
		.order('due_at', { ascending: true, nullsFirst: true });

	query = applyKeywordSearch(query, searchTerm, ['title', 'description']);

	query = applyArchivedReadFilter(query, args);
	({ q: query } = await scopeEntityQueryToReadableProject(context, query, args.project_id));

	if (args.state_key) {
		query = query.eq('state_key', args.state_key);
	}

	const limit = Math.min(args.limit ?? 20, 50);
	query = query.limit(limit);

	const { data, count, error } = await query;
	if (error) throw error;

	return {
		milestones: markArchivedRows(data ?? [], args),
		total: count ?? data?.length ?? 0,
		message: `Found ${data?.length ?? 0} milestones matching "${searchTerm}".${archivedReadNote(args)}`
	};
}

export async function searchOntoRisks(
	context: AgenticChatSharedReadContextV1,
	args: SharedSearchOntoRisksArgs
): Promise<{
	risks: any[];
	total: number;
	message: string;
}> {
	const searchTerm = resolveSearchTerm(args);
	if (!searchTerm) {
		throw new Error('Search term is required for search_onto_risks');
	}

	let query = (context.client as any)
		.from('onto_risks')
		.select(
			'id, project_id, title, impact, probability, state_key, content, type_key, props, created_at, updated_at',
			{ count: 'exact' }
		)
		.order('updated_at', { ascending: false });

	query = applyKeywordSearch(query, searchTerm, ['title', 'content']);

	query = applyArchivedReadFilter(query, args);
	({ q: query } = await scopeEntityQueryToReadableProject(context, query, args.project_id));

	if (args.state_key) {
		query = query.eq('state_key', args.state_key);
	}

	if (args.impact) {
		query = query.eq('impact', args.impact);
	}

	const limit = Math.min(args.limit ?? 20, 50);
	query = query.limit(limit);

	const { data, count, error } = await query;
	if (error) throw error;

	return {
		risks: markArchivedRows(data ?? [], args),
		total: count ?? data?.length ?? 0,
		message: `Found ${data?.length ?? 0} risks matching "${searchTerm}".${archivedReadNote(args)}`
	};
}

// ============================================
// GET DETAILS OPERATIONS
// ============================================

export async function getOntoProjectDetails(
	context: AgenticChatSharedReadContextV1,
	args: SharedGetOntoProjectDetailsArgs
): Promise<any> {
	const details = await loadCompactProjectDetails(context, args.project_id);
	if (!details) {
		return buildDetailNotFoundPayload({
			entityType: 'project',
			idKey: 'project_id',
			id: args.project_id,
			listTool: 'list_onto_projects',
			searchTool: 'search_onto_projects'
		});
	}

	return {
		...details,
		message: 'Compact ontology project details loaded.'
	};
}

export async function getOntoDocumentDetails(
	context: AgenticChatSharedReadContextV1,
	args: SharedGetOntoDocumentDetailsArgs
): Promise<any> {
	const details = await loadAgentDocumentDetails(context, args.document_id);
	if (!details?.document) {
		return buildDetailNotFoundPayload({
			entityType: 'document',
			idKey: 'document_id',
			id: args.document_id,
			listTool: 'list_onto_documents',
			searchTool: 'search_onto_documents'
		});
	}

	// A table document's body is a generated markdown projection of its rows; the
	// table tools read it typed and paged, and edit it by row (BuildOS Tables).
	if (isTableTypeKey((details.document as Record<string, unknown>).type_key as string)) {
		return {
			...details,
			message:
				'This document is a table. Use get_onto_table_details and read_table_rows to read it, and update_onto_table_rows / update_onto_table to change it; its body cannot be edited directly.'
		};
	}

	// A body over the inline cap reaches the model as a preview (the compactor
	// owns that cut); its section index rides along so the next call can be one
	// read_document_section with the anchors it needs, not an outline read first.
	const body = documentBodyText(details.document as Record<string, any>);
	if (body.length > DOCUMENT_INLINE_BODY_MAX_CHARS) {
		const index = buildDocumentSectionIndex(extractOutline(body).nodes);
		return {
			...details,
			sections: index.sections,
			...(index.omitted > 0 ? { sections_omitted: index.omitted } : {}),
			message: 'Complete ontology document details loaded.'
		};
	}

	return {
		...details,
		message: 'Complete ontology document details loaded.'
	};
}

/** Both tools read prose by heading; a table's body is a generated view its own tools read. */
const TABLE_DOCUMENT_READ_MESSAGE =
	'This document is a table. Use get_onto_table_details and read_table_rows to read it; its body is a generated view of its rows.';

/**
 * Project Knowledge Layer (L2): return just the heading outline of a document.
 * Cheap "what is this doc about" scan — lets the agent decide relevance and pick
 * a section to read without pulling the full body. Computed live from content.
 * Headings come back flat, in document order, a page at a time (`offset` /
 * `next_offset`), so every anchor of a long document is reachable.
 * A short body (≤ DOCUMENT_INLINE_BODY_MAX_CHARS) comes back whole as well, so
 * an outline-first turn on a short document needs no section reads.
 */
export async function getDocumentOutline(
	context: AgenticChatSharedReadContextV1,
	args: SharedGetDocumentOutlineArgs
): Promise<any> {
	const details = await loadAgentDocumentDetails(context, args.document_id);
	const document = details?.document as Record<string, any> | undefined;
	if (!document) {
		return buildDetailNotFoundPayload({
			entityType: 'document',
			idKey: 'document_id',
			id: args.document_id,
			listTool: 'list_onto_documents',
			searchTool: 'search_onto_documents'
		});
	}
	if (isTableTypeKey(document.type_key as string)) {
		return {
			document_id: document.id,
			project_id: document.project_id,
			title: document.title ?? null,
			type_key: document.type_key,
			is_table: true,
			message: TABLE_DOCUMENT_READ_MESSAGE
		};
	}

	const content = typeof document.content === 'string' ? document.content : '';
	const outline = extractOutline(content);
	const page = buildDocumentOutlinePage(outline.nodes, normalizeReadOffset(args.offset));
	const headingCount = page.total;
	const find = typeof args.find === 'string' && args.find.trim() ? args.find : null;
	const found = find ? findInDocument(content, find) : null;
	const inlineBody = content.length <= DOCUMENT_INLINE_BODY_MAX_CHARS;
	const paged = page.offset > 0 || page.nextOffset !== null;
	// Says exactly which headings this result holds; a partial page never reads as the whole.
	const loaded =
		headingCount === 0
			? 'This document has no markdown headings.'
			: !paged
				? `Outline loaded: ${headingCount} headings.`
				: page.headings.length === 0
					? `Offset ${page.offset} is past the last heading (${headingCount} headings).`
					: `Outline: headings ${page.offset + 1} to ${page.offset + page.headings.length} of ${headingCount}.${
							page.nextOffset !== null
								? ` Call get_document_outline again with offset ${page.nextOffset} for the rest.`
								: ' That is the end.'
						}`;
	const outlineMessage = inlineBody
		? `${loaded} Short document: its full body is in content, so no section reads are needed.`
		: headingCount > 0
			? `${loaded} Read every section you need in one read_document_section call with anchors.`
			: `${loaded} Read its body with read_document_section and offset 0.`;

	return {
		document_id: document.id,
		project_id: document.project_id,
		title: document.title ?? null,
		content_length: content.length,
		heading_count: headingCount,
		outline: page.headings,
		...(paged ? { offset: page.offset } : {}),
		...(page.nextOffset !== null ? { next_offset: page.nextOffset } : {}),
		...(inlineBody ? { content } : {}),
		...(found ? { find: found } : {}),
		message: found
			? `${outlineMessage} Found ${found.total_matches} line${found.total_matches === 1 ? '' : 's'} matching "${find}"; each text is exact, so copy it into update_onto_document edits old_text.`
			: outlineMessage
	};
}

/**
 * Requested anchors in order: `anchors` (array, or a JSON-array string some
 * models send) after the legacy single `anchor`, trimmed and de-duplicated.
 */
function requestedSectionAnchors(args: SharedReadDocumentSectionArgs): string[] {
	const raw: unknown[] = [];
	if (typeof args.anchor === 'string') raw.push(args.anchor);
	const anchors: unknown = args.anchors;
	if (Array.isArray(anchors)) {
		raw.push(...anchors);
	} else if (typeof anchors === 'string') {
		const trimmed = anchors.trim();
		let parsed: unknown = null;
		if (trimmed.startsWith('[')) {
			try {
				parsed = JSON.parse(trimmed);
			} catch {
				parsed = null;
			}
		}
		if (Array.isArray(parsed)) raw.push(...parsed);
		else raw.push(trimmed);
	}
	const out: string[] = [];
	for (const value of raw) {
		if (typeof value !== 'string') continue;
		const anchor = value.trim();
		if (anchor && !out.includes(anchor)) out.push(anchor);
	}
	return out;
}

/**
 * The heading a requested reference names. An exact anchor wins. Otherwise the forms a
 * model copies from elsewhere still resolve, as long as they name one heading only:
 * `#budget`, the heading text itself in any case, or a card's `Budget (budget)`. Anything
 * else misses, and the caller answers with the real anchors.
 */
function resolveSectionReference(
	nodes: readonly DocOutlineNode[],
	reference: string
): DocOutlineNode | null {
	const byAnchor = (anchor: string) => nodes.find((node) => node.anchor === anchor) ?? null;
	const exact = byAnchor(reference);
	if (exact) return exact;
	// "#budget" or "## Budget": the leading marks are not part of the anchor or the heading.
	const bare = reference.replace(/^#+\s*/, '').trim();
	if (!bare) return null;
	if (bare !== reference) {
		const unhashed = byAnchor(bare);
		if (unhashed) return unhashed;
	}
	const wanted = bare.toLowerCase();
	const byText = nodes.filter((node) => node.text.trim().toLowerCase() === wanted);
	if (byText.length === 1) return byText[0]!;
	// "Notes (notes-2)", as a document card prints a section: the anchor in the brackets.
	const trailing = /\(([^()\s]+)\)$/.exec(bare)?.[1];
	return trailing ? byAnchor(trailing) : null;
}

function normalizeReadOffset(value: unknown): number {
	const numeric = typeof value === 'string' ? Number(value) : value;
	return typeof numeric === 'number' && Number.isFinite(numeric)
		? Math.max(0, Math.floor(numeric))
		: 0;
}

function quoteAnchors(anchors: readonly string[]): string {
	return anchors.map((anchor) => `"${anchor}"`).join(', ');
}

/**
 * Project Knowledge Layer (L2): return document sections by heading anchor, or
 * the body itself, up to DOCUMENT_SECTION_READ_BUDGET_CHARS per call.
 *
 * Several anchors come back in one call (audit 2026-10-17 S8: doc-heavy turns
 * spent a round per section batch); each section includes its subsections, so
 * a requested anchor nested inside another requested one is read once. Without
 * anchors the call reads the body, which continues a detail preview and is the
 * only way to read a long document that has no headings. `offset` continues a
 * truncated read; `next_offset` says where. Re-parses live content, so slices
 * are always correct even after edits.
 */
export async function readDocumentSection(
	context: AgenticChatSharedReadContextV1,
	args: SharedReadDocumentSectionArgs
): Promise<any> {
	const details = await loadAgentDocumentDetails(context, args.document_id);
	const document = details?.document as Record<string, any> | undefined;
	if (!document) {
		return buildDetailNotFoundPayload({
			entityType: 'document',
			idKey: 'document_id',
			id: args.document_id,
			listTool: 'list_onto_documents',
			searchTool: 'search_onto_documents'
		});
	}

	const base = {
		document_id: document.id,
		project_id: document.project_id,
		title: document.title ?? null
	};
	if (isTableTypeKey(document.type_key as string)) {
		return {
			...base,
			type_key: document.type_key,
			is_table: true,
			found: false,
			message: TABLE_DOCUMENT_READ_MESSAGE
		};
	}

	const content = typeof document.content === 'string' ? document.content : '';
	const requested = requestedSectionAnchors(args);

	let text = content;
	let sections: Array<{ anchor: string; heading: string; level: number; chars: number }> = [];
	const notFound: string[] = [];
	let available: string[] = [];
	if (requested.length > 0) {
		const outline = extractOutline(content);
		const nodes = flattenOutlineNodes(outline.nodes);
		const matched: DocOutlineNode[] = [];
		for (const anchor of requested) {
			const node = resolveSectionReference(nodes, anchor);
			if (!node) notFound.push(anchor);
			else if (!matched.includes(node)) matched.push(node);
		}
		if (notFound.length > 0) available = collectOutlineAnchors(outline.nodes);
		if (matched.length === 0) {
			return {
				...base,
				...(requested.length === 1 ? { anchor: requested[0] } : { anchors: requested }),
				found: false,
				available_anchors: available,
				message:
					available.length > 0
						? `No section with anchor ${quoteAnchors(requested)}. Available anchors: ${available.join(', ')}.`
						: `No section with anchor ${quoteAnchors(requested)}. This document has no headings; omit anchors to read its body from offset 0.`
			};
		}
		// A section already includes its subsections: drop a requested node that
		// sits inside another requested node's span so nothing is read twice.
		const selected = matched.filter(
			(node) =>
				!matched.some(
					(other) =>
						other !== node &&
						other.char_start < node.char_start &&
						node.char_end <= other.char_end
				)
		);
		const parts = selected.map((node) => ({
			node,
			text: content.slice(node.char_start, node.char_end).trim()
		}));
		text = parts.map((part) => part.text).join('\n\n');
		sections = parts.map((part) => ({
			anchor: part.node.anchor,
			heading: part.node.text,
			level: part.node.level,
			chars: part.text.length
		}));
	}

	const start = Math.min(normalizeReadOffset(args.offset), text.length);
	const end = documentSliceEnd(text, start, DOCUMENT_SECTION_READ_BUDGET_CHARS);
	const truncated = end < text.length;
	const single = requested.length > 0 && sections.length === 1 ? sections[0]! : null;
	const subject =
		requested.length === 0
			? 'Document body'
			: single
				? `Section "${single.heading}"`
				: `${sections.length} sections`;
	let message: string;
	if (text.length > 0 && start >= text.length) {
		message = `Offset ${start} is at the end of the text (${text.length} chars); nothing is left to read.`;
	} else if (truncated) {
		message = `${subject}: returned chars ${start} to ${end} of ${text.length}. To read on, call read_document_section again with the same arguments and offset ${end}.`;
	} else if (start > 0) {
		message = `${subject}: returned chars ${start} to ${end} of ${text.length}, the end.`;
	} else if (requested.length === 0) {
		message = `Document body loaded (${text.length} chars).`;
	} else {
		message = single
			? `Section "${single.heading}" loaded.`
			: `${sections.length} sections loaded (${text.length} chars).`;
	}
	if (notFound.length > 0) {
		message += ` Not found: ${quoteAnchors(notFound)}. Available anchors: ${available.join(', ')}.`;
	}

	return {
		...base,
		found: true,
		...(single ? { anchor: single.anchor, heading: single.heading, level: single.level } : {}),
		...(requested.length > 0 && !single ? { sections } : {}),
		...(notFound.length > 0
			? { not_found_anchors: notFound, available_anchors: available }
			: {}),
		content: text.slice(start, end),
		offset: start,
		total_chars: text.length,
		truncated,
		...(truncated ? { next_offset: end } : {}),
		message
	};
}
