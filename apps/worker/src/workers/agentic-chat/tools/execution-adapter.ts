// apps/worker/src/workers/agentic-chat/tools/execution-adapter.ts
import {
	type Database,
	type JsonObject,
	type JsonValue,
	canonicalizeAgenticChatJson
} from '@buildos/shared-types';
import type { SupabaseClient } from '@supabase/supabase-js';
import { OPENROUTER_PRIVATE_PROVIDER, type JevDecider } from '@buildos/smart-llm';
import type { ContextFinderReadClient } from '@buildos/agentic-chat-runtime/context-finder';
import {
	type WebResearchPort,
	WebResearchPortError,
	resolveUserCivilTimezone
} from '@buildos/shared-agent-ops';
import {
	AGENTIC_CHAT_CONTROL_TOOL_NAMES,
	AGENTIC_CHAT_REVIEWER_CONTROL_TOOL_NAMES,
	AGENTIC_CHAT_STANDARD_CONTROL_TOOL_NAMES_V1,
	APPROVE_MUTATION_BATCH_REVIEW_TOOL_NAME,
	APPROVE_TURN_CONTRACT_REVIEW_TOOL_NAME,
	type AgenticChatReviewerControlToolName,
	REQUEST_PROPOSAL_REVISION_TOOL_NAME,
	REQUEST_TURN_CLARIFICATION_TOOL_NAME,
	TOOL_METADATA
} from '@buildos/agentic-chat-runtime/catalog';
import {
	AGENTIC_CHAT_SHARED_READ_TOOL_NAMES_V1,
	type AgenticChatCalendarReadPortV1,
	type AgenticChatEmailReadPortV1,
	type AgenticChatEmbeddingsPortV1,
	createOpenRouterPdfPageVisionV1,
	type PdfPageVisionV1,
	type AgenticChatSharedReadContextV1,
	type AgenticChatToolAccessPortV1,
	executeAgenticChatSharedReadToolV1,
	isAgenticChatSharedReadToolNameV1
} from '@buildos/agentic-chat-runtime/tools';
import { createEmbeddingsClientFromEnv } from '@buildos/shared-agent-ops/embeddings/openai-embeddings';
import {
	type ArchiveStateTarget,
	type ArchiveStateVerification,
	readGatewayArchiveState
} from '@buildos/shared-agent-ops/gateway/op-execution-gateway';
import {
	evaluateAgenticChatWebEgressProvenance,
	executeAgenticChatStandardControlToolV1,
	getRequestArchiveTargets,
	isAgenticChatContentFreeEmailToolNameV1,
	isAgenticChatStandardControlToolNameV1,
	isAgenticChatWebEgressToolName,
	normalizeAgenticChatWebSearchArguments,
	parseMutationReviewFindings,
	parseRequestExpectation,
	searchTelemetryColumns,
	serializeTurnContractForDeclaration
} from '@buildos/agentic-chat-runtime/loop';
import { runWithAbortableDeadline, throwIfAborted } from '../shared/abortable-deadline';
import {
	createWorkerDocumentDraftCheckersFactoryFromEnv,
	createWorkerDocumentDrafterFactoryFromEnv,
	type WorkerDocumentDraftCheckersFactory,
	type WorkerDocumentDraftUsage,
	type WorkerDocumentDrafterFactory
} from './document-drafter-port';
import {
	createWorkerArtifactWriterFactoryFromEnv,
	type WorkerArtifactWriterFactory
} from './artifact-writer-port';
import type { AgenticChatReadToolPortV1 } from '../turn/executor-contracts';
import { AgenticChatProviderExecutionError } from '../provider/contracts';
import {
	WorkerAgenticChatToolAccessAdapter,
	WorkerTurnAgenticChatToolAccess
} from './worker-access-adapter';
import { createWorkerAgenticChatCalendarReadPort } from './calendar-read-port';
import { createWorkerAgenticChatEmailReadPort } from './email-read-port';
import { loadEmailScanProjectBrief } from './email-scan';
import { type EmailScanLedger, SupabaseEmailScanLedger } from './email-scan-ledger';
import { readPaidToolCharge } from '../../agent-run/webResearchPort';
import {
	type WebContentCheck,
	checkWebToolResult,
	describeWebContentFlag
} from '../../agent-run/webContentCheck';
import { type TavilyUsageLogger, logTavilyCharge } from './tavily-usage';
import type { EmailSearchProvenanceJudge } from './email-search-provenance';
import type { AgenticChatWebSearchReviewPort } from './web-search-review';
import {
	WEB_NAVIGATE_TOOL_NAME,
	type WebNavigatePort,
	describeWebNavigationStep
} from './web-navigate';
import { KNOWLEDGE_SEARCH_TOOL_NAMES, type KnowledgeSearchPort } from './knowledge-search';
import { describeKnowledgeSearchStep } from './knowledge-search-plan';
import {
	GuidedSearchError,
	readKnowledgeSelectionSection
} from '@buildos/shared-agent-ops/knowledge';
import {
	type AgentRunWebUrlCapabilityLedger,
	createAgentRunWebUrlCapabilityLedger
} from '../../agent-run/webUrlCapabilityLedger';
import {
	type ProposalDuplicateCheckRefV1,
	isProposalCardResult
} from '@buildos/shared-agent-ops/chat-cards/proposal-card';
import { startConsolidationCheck } from '../../consolidation/startCheck';

const PROJECT_OVERVIEW_TOOL_NAME = 'get_project_overview';
// The runtime catalog owns the reviewer control names; re-exported for existing importers.
export {
	APPROVE_MUTATION_BATCH_REVIEW_TOOL_NAME,
	APPROVE_TURN_CONTRACT_REVIEW_TOOL_NAME,
	REQUEST_PROPOSAL_REVISION_TOOL_NAME
};
/**
 * Every harness control the worker recognizes: the standard disposition
 * declarations plus the reviewer-only decisions
 * (`AGENTIC_CHAT_REVIEWER_CONTROL_TOOL_NAMES`). `approve_mutation_batch_review`
 * is the approval of the SHA-bound batch lane (AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08
 * Decision 1): the reviewer binds the digest of the exact proposed calls and the
 * worker then executes those held calls unchanged. `buildReviewerMimicryRepairRequest`
 * still intercepts an ACTING model that imitates a reviewer name; only the
 * reviewer lane can reach the runners below.
 */
export const AGENTIC_CHAT_CONTROL_TOOL_NAMES_V1 = AGENTIC_CHAT_CONTROL_TOOL_NAMES;
const AGENTIC_CHAT_CONTROL_TOOL_NAME_SET_V1 = new Set<string>(AGENTIC_CHAT_CONTROL_TOOL_NAMES_V1);

export function isAgenticChatControlToolNameV1(value: unknown): value is string {
	return typeof value === 'string' && AGENTIC_CHAT_CONTROL_TOOL_NAME_SET_V1.has(value);
}
/**
 * Semantic discovery (explore_project) embeds the query text via OpenRouter's
 * embeddings endpoint (text-embedding-3-small, ZDR required; no direct OpenAI
 * route). Without an OpenRouter key the port stays unset and explore_project
 * reports itself unavailable instead of failing the turn.
 */
function createWorkerEmbeddingsPortFromEnv(): AgenticChatEmbeddingsPortV1 | undefined {
	const client = createEmbeddingsClientFromEnv(process.env);
	if (!client) return undefined;
	return { embedQuery: (text, options) => client.embedOne(text, options) };
}

/**
 * Reading a chart, diagram or scanned page of a project PDF (read_onto_asset_pages) is one
 * vision call per page through OpenRouter under the private provider policy, made the
 * first time the page is opened and saved. Without a key the port stays unset and those
 * pages come back with their text and a note that the picture is unread.
 */
function createWorkerPdfPageVisionFromEnv(): PdfPageVisionV1 | undefined {
	const apiKey =
		process.env.PRIVATE_OPENROUTER_API_KEY?.trim() || process.env.OPENROUTER_API_KEY?.trim();
	if (!apiKey) return undefined;
	return createOpenRouterPdfPageVisionV1({ apiKey, provider: OPENROUTER_PRIVATE_PROVIDER });
}

const MAX_RESULT_BYTES = 480 * 1024;
/**
 * A proposal card waits this long for its duplicate check to start, then shows
 * without the strip. The start reuses a same-set check from the last 15
 * minutes, so a slow start still lands and the next card picks it up.
 */
export const AGENTIC_CHAT_PROPOSAL_DUPLICATE_CHECK_TIMEOUT_MS = 1_500;
const MAX_TURN_SECURITY_STATES = 1_024;
const TURN_SECURITY_STATE_TTL_MS = 20 * 60_000;
export const AGENTIC_CHAT_READ_TOOL_TIMEOUT_MS = 30_000;
export const AGENTIC_CHAT_WEB_RESEARCH_TOOL_TIMEOUT_MS = 60_000;
/**
 * propose_document_changes drafts up to 20 documents, a few at a time. The tool itself stops
 * starting drafts after about two minutes and reports the rest as not drafted, so this
 * deadline is a backstop under the turn's five-minute limit.
 */
export const AGENTIC_CHAT_DOCUMENT_DRAFTS_TOOL_TIMEOUT_MS = 180_000;
const DOCUMENT_CHANGES_TOOL_NAME = 'propose_document_changes';
/**
 * draft_artifact asks a writer model for a whole page (6 to 11 seconds measured, 75 allowed)
 * and may ask once more. It shares the long deadline above.
 */
const ARTIFACT_TOOL_NAME = 'draft_artifact';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type WorkerExecutableReviewControlToolNameV1 = AgenticChatReviewerControlToolName;
type WorkerReviewControlToolRunnerV1 = (args: JsonObject) => Promise<Record<string, unknown>>;
const WORKER_EXECUTABLE_REVIEW_CONTROL_TOOL_NAME_SET_V1 = new Set<string>(
	AGENTIC_CHAT_REVIEWER_CONTROL_TOOL_NAMES
);

type TurnSecurityState = {
	userId: string;
	privateContentRead: boolean;
	expiresAt: number;
	webUrls: AgentRunWebUrlCapabilityLedger;
	searchReviews: Map<string, Promise<boolean>>;
	reviewIndex: number;
};

function isWorkerReviewControlToolNameV1(
	value: unknown
): value is WorkerExecutableReviewControlToolNameV1 {
	return (
		typeof value === 'string' && WORKER_EXECUTABLE_REVIEW_CONTROL_TOOL_NAME_SET_V1.has(value)
	);
}

/**
 * These controls belong to the worker's independent-review protocol, not the
 * host-neutral runtime. Promote them only if a second host adopts that protocol.
 */
const WORKER_REVIEW_CONTROL_TOOL_RUNNERS_V1: Readonly<
	Record<WorkerExecutableReviewControlToolNameV1, WorkerReviewControlToolRunnerV1>
> = Object.freeze({
	[APPROVE_TURN_CONTRACT_REVIEW_TOOL_NAME]: (args) => {
		const reason = typeof args.reason === 'string' ? args.reason.trim().slice(0, 500) : '';
		const contractSha256 =
			typeof args.contract_sha256 === 'string' ? args.contract_sha256.trim() : '';
		if (!reason || !/^[0-9a-f]{64}$/.test(contractSha256)) {
			throw new Error(
				'Turn contract review approval failed: provide a reason and the exact reviewed contract SHA-256.'
			);
		}
		return Promise.resolve({
			status: 'turn_contract_review_approved',
			reason,
			contract_sha256: contractSha256,
			instruction:
				'The independently reviewed contract may proceed. Execute only its approved semantic outcomes.'
		});
	},
	[APPROVE_MUTATION_BATCH_REVIEW_TOOL_NAME]: (args) => {
		const reason = typeof args.reason === 'string' ? args.reason.trim().slice(0, 500) : '';
		const batchSha256 = typeof args.batch_sha256 === 'string' ? args.batch_sha256.trim() : '';
		if (!reason || !/^[0-9a-f]{64}$/.test(batchSha256)) {
			throw new Error(
				'Mutation batch review approval failed: provide a reason and the exact reviewed batch SHA-256.'
			);
		}
		const expectation = parseRequestExpectation(args.request_expectation);
		if (args.request_expectation !== undefined && !expectation) {
			throw new Error('Mutation batch review approval failed: invalid request expectation.');
		}
		return Promise.resolve({
			status: 'mutation_batch_review_approved',
			reason,
			batch_sha256: batchSha256,
			...(expectation
				? { request_expectation: serializeTurnContractForDeclaration(expectation) }
				: {}),
			...(expectation && typeof args.receipt_only === 'boolean'
				? { receipt_only: args.receipt_only }
				: {}),
			instruction:
				'The independently reviewed calls may execute exactly as reviewed. The worker runs them; do not re-propose them.'
		});
	},
	[REQUEST_PROPOSAL_REVISION_TOOL_NAME]: (args) => {
		const reason = typeof args.reason === 'string' ? args.reason.trim().slice(0, 1200) : '';
		const requiredCorrection =
			typeof args.required_correction === 'string'
				? args.required_correction.trim().slice(0, 2000)
				: '';
		if (!reason || !requiredCorrection) {
			throw new Error(
				'Proposal revision failed: state what is wrong with the proposal and the exact correction required.'
			);
		}
		const findings = parseMutationReviewFindings(args.findings);
		if (!findings) throw new Error('Proposal revision failed: invalid structured findings.');
		return Promise.resolve({
			status: 'revision_required',
			reason,
			required_correction: requiredCorrection,
			...(findings.length ? { findings } : {}),
			...(args.corrected_contract && typeof args.corrected_contract === 'object'
				? { corrected_contract: args.corrected_contract }
				: {}),
			instruction:
				'Independent review returned this proposal to the acting model for correction. Correct it; do not ask the user.'
		});
	}
});

export const AGENTIC_CHAT_WEB_RESEARCH_TOOL_NAMES_V1 = Object.freeze([
	'web_search',
	'web_visit',
	WEB_NAVIGATE_TOOL_NAME
] as const);

/**
 * Guided search (2026-11-22): `find_in_knowledge` reads the user's knowledge graph and has a
 * decision model judge each entry; `explore_knowledge` runs one hop of web search and saves
 * what it finds. Both run through the injected port (knowledge-search.ts).
 */
export const AGENTIC_CHAT_KNOWLEDGE_SEARCH_TOOL_NAMES_V1 = Object.freeze([
	...KNOWLEDGE_SEARCH_TOOL_NAMES
] as const);
const EXPLORE_KNOWLEDGE_TOOL_NAME = 'explore_knowledge';

function isKnowledgeSearchToolName(
	toolName: string
): toolName is (typeof AGENTIC_CHAT_KNOWLEDGE_SEARCH_TOOL_NAMES_V1)[number] {
	return (AGENTIC_CHAT_KNOWLEDGE_SEARCH_TOOL_NAMES_V1 as readonly string[]).includes(toolName);
}

/**
 * Does executing this tool taint subsequent mailbox searches? Every shared
 * read reaches user-scoped workspace or mailbox content except the three email
 * account tools, whose payloads carry connection plumbing and no content.
 * Excluding them is load-bearing, not a relaxation: `search_email_messages`
 * cannot run without the connection ids `list_email_accounts` returns, so
 * tainting that prerequisite would make Gmail search permanently unreachable.
 */
function contributesPrivateContentTaint(toolName: string): boolean {
	return (
		isAgenticChatSharedReadToolNameV1(toolName) &&
		!isAgenticChatContentFreeEmailToolNameV1(toolName)
	);
}

export const AGENTIC_CHAT_PRODUCTION_READ_TOOL_NAMES_V1 = Object.freeze([
	...AGENTIC_CHAT_STANDARD_CONTROL_TOOL_NAMES_V1,
	...AGENTIC_CHAT_SHARED_READ_TOOL_NAMES_V1,
	...AGENTIC_CHAT_REVIEWER_CONTROL_TOOL_NAMES,
	...AGENTIC_CHAT_WEB_RESEARCH_TOOL_NAMES_V1,
	...AGENTIC_CHAT_KNOWLEDGE_SEARCH_TOOL_NAMES_V1
]);

/**
 * Keep the provider and executor on the same reviewed name catalog. The actual
 * schemas remain the immutable admission artifact's definitions so execution
 * preserves the exact context-specific surface selected at admission.
 */
const AGENTIC_CHAT_PRODUCTION_READ_TOOL_NAME_SET_V1 = new Set(
	AGENTIC_CHAT_PRODUCTION_READ_TOOL_NAMES_V1 as readonly string[]
);

type AgenticChatProductionReadToolNameV1 =
	(typeof AGENTIC_CHAT_PRODUCTION_READ_TOOL_NAMES_V1)[number];

export function isAgenticChatProductionReadToolNameV1(
	value: unknown
): value is AgenticChatProductionReadToolNameV1 {
	return typeof value === 'string' && AGENTIC_CHAT_PRODUCTION_READ_TOOL_NAME_SET_V1.has(value);
}

/**
 * Shared-allowlist production read adapter. Dispatches every allowlisted read
 * to the shared implementations in `@buildos/agentic-chat-runtime/tools` over
 * the worker access adapter. No mutation capability is present.
 */
export class AgenticChatToolExecutionAdapter implements AgenticChatReadToolPortV1 {
	private readonly now: () => number;
	private readonly timeoutMs: number;
	private readonly webResearchTimeoutMs: number;
	private readonly createAccessAdapter: (userId: string) => AgenticChatToolAccessPortV1;
	/**
	 * Built per (user, turn) on first calendar read, never at boot: composing the
	 * Google services is cheap and env-free here, but keeping it lazy means a
	 * worker deployed without the Calendar OAuth variables still starts, and the
	 * missing credentials surface as `coverage: 'unavailable'` on the one tool
	 * call that needed them.
	 */
	private readonly createCalendarPort: (userId: string) => AgenticChatCalendarReadPortV1;
	private readonly turnCalendarPorts = new Map<
		string,
		{ expiresAt: number; port: AgenticChatCalendarReadPortV1 }
	>();
	/**
	 * Built per (user, turn) on first email read, for the same reason as the
	 * calendar port — and additionally because the shared email tools hang their
	 * per-turn call cap, character budget, and search-receipt set off the port
	 * instance. One port per turn is therefore the budget boundary.
	 */
	private readonly createEmailPort: (
		userId: string,
		turn: { turnRunId: string; sessionId: string }
	) => AgenticChatEmailReadPortV1;
	private readonly turnEmailPorts = new Map<
		string,
		{ expiresAt: number; port: AgenticChatEmailReadPortV1 }
	>();
	/**
	 * Access adapters are cached per user so the actorId RPC amortizes across
	 * the many tool calls of one turn. Bounded: the worker process is
	 * long-lived, so the cache is cleared once it holds 256 users rather than
	 * growing without limit.
	 */
	private readonly accessAdapters = new Map<string, AgenticChatToolAccessPortV1>();
	/**
	 * Outbound research is a data-egress capability, not an ordinary read. Once a
	 * turn has loaded user-scoped workspace content, keep later web requests from
	 * carrying that content to a model-selected destination.
	 */
	private readonly turnSecurityStates = new Map<string, TurnSecurityState>();
	/**
	 * Per-turn memo of `users.timezone`, keyed like the security state. A turn
	 * runs many read tools and each one carries the civil zone on its context;
	 * without this the worker would re-query `users` on every one of them.
	 */
	private readonly turnTimezones = new Map<
		string,
		{ expiresAt: number; timezone: Promise<string | null> }
	>();
	/**
	 * Per-turn project-access memo (pipeline audit S7), keyed like the security
	 * state: a membership check that passed is not re-run for the rest of the
	 * turn. Denials are never cached; a batch that may write drops it.
	 */
	private readonly turnAccess = new Map<
		string,
		{ expiresAt: number; access: WorkerTurnAgenticChatToolAccess }
	>();
	private readonly securityNow: () => number;
	private readonly maxTurnSecurityStates: number;
	private readonly maxTurnSecurityStatesPerUser: number;
	private readonly turnSecurityStateTtlMs: number;
	private readonly embeddings: AgenticChatEmbeddingsPortV1 | undefined;
	private readonly pdfPageVision: PdfPageVisionV1 | undefined;
	private readonly documentDrafter: WorkerDocumentDrafterFactory | undefined;
	private readonly documentDraftCheckers: WorkerDocumentDraftCheckersFactory | undefined;
	private readonly artifactWriter: WorkerArtifactWriterFactory | undefined;
	private readonly verifyArchiveState: (input: {
		userId: string;
		projectId: string | null;
		targets: ArchiveStateTarget[];
		signal: AbortSignal;
	}) => Promise<ArchiveStateVerification>;
	/** The duplicate-check start a proposal card kicks off (never throws). */
	private readonly startConsolidationCheck: typeof startConsolidationCheck;
	private readonly duplicateCheckTimeoutMs: number;

	constructor(
		private readonly client: SupabaseClient<Database>,
		options: {
			now?: () => number;
			timeoutMs?: number;
			webResearchTimeoutMs?: number;
			webResearch?: WebResearchPort;
			/** Logs each paid web_search under the user and turn. */
			usage?: TavilyUsageLogger;
			webNavigator?: WebNavigatePort;
			/**
			 * The tripwire on web text (webContentCheck.ts). Absent → web results are
			 * returned unchecked.
			 */
			webContentCheck?: WebContentCheck;
			/** Guided search: find_in_knowledge and explore_knowledge. */
			knowledgeSearch?: KnowledgeSearchPort;
			webSearchReviewer?: AgenticChatWebSearchReviewPort;
			createAccessAdapter?: (userId: string) => AgenticChatToolAccessPortV1;
			verifyArchiveState?: AgenticChatToolExecutionAdapter['verifyArchiveState'];
			createCalendarPort?: (userId: string) => AgenticChatCalendarReadPortV1;
			createEmailPort?: (
				userId: string,
				turn: { turnRunId: string; sessionId: string }
			) => AgenticChatEmailReadPortV1;
			/** Jev for `scan_email_inbox` relevance scores; unset = unscored scans. */
			emailRelevanceDecider?: JevDecider;
			/** `scan_email_inbox` cursor; defaults to the Supabase ledger when its secret is set. */
			emailScanLedger?: EmailScanLedger | null;
			/** Jev check that a Gmail search serves what the user asked for. */
			emailSearchProvenance?: EmailSearchProvenanceJudge;
			embeddings?: AgenticChatEmbeddingsPortV1;
			/** Vision read of a PDF page picture; `null` turns it off. Defaults from the environment. */
			pdfPageVision?: PdfPageVisionV1 | null;
			/** Drafts for propose_document_changes; `null` turns it off. Defaults from the environment. */
			documentDrafter?: WorkerDocumentDrafterFactory | null;
			/** Null turns the line-by-line check of drafts off (drafts are then shown unchecked). */
			documentDraftCheckers?: WorkerDocumentDraftCheckersFactory | null;
			/** The page writer for draft_artifact; `null` turns it off. Defaults from the environment. */
			artifactWriter?: WorkerArtifactWriterFactory | null;
			securityNow?: () => number;
			maxTurnSecurityStates?: number;
			maxTurnSecurityStatesPerUser?: number;
			turnSecurityStateTtlMs?: number;
			/** Proposal cards' duplicate-check start; defaults to the consolidation worker's. */
			startConsolidationCheck?: typeof startConsolidationCheck;
			duplicateCheckTimeoutMs?: number;
		} = {}
	) {
		this.startConsolidationCheck = options.startConsolidationCheck ?? startConsolidationCheck;
		this.duplicateCheckTimeoutMs =
			options.duplicateCheckTimeoutMs ?? AGENTIC_CHAT_PROPOSAL_DUPLICATE_CHECK_TIMEOUT_MS;
		this.now = options.now ?? Date.now;
		this.timeoutMs = options.timeoutMs ?? AGENTIC_CHAT_READ_TOOL_TIMEOUT_MS;
		this.webResearchTimeoutMs =
			options.webResearchTimeoutMs ?? AGENTIC_CHAT_WEB_RESEARCH_TOOL_TIMEOUT_MS;
		this.securityNow = options.securityNow ?? Date.now;
		this.maxTurnSecurityStates = Math.max(
			1,
			Math.floor(options.maxTurnSecurityStates ?? MAX_TURN_SECURITY_STATES)
		);
		this.maxTurnSecurityStatesPerUser = Math.max(
			1,
			Math.min(
				this.maxTurnSecurityStates,
				Math.floor(
					options.maxTurnSecurityStatesPerUser ??
						Math.max(1, Math.min(64, this.maxTurnSecurityStates / 4))
				)
			)
		);
		this.turnSecurityStateTtlMs = Math.max(
			1,
			Math.floor(options.turnSecurityStateTtlMs ?? TURN_SECURITY_STATE_TTL_MS)
		);
		this.webResearch = options.webResearch;
		this.usage = options.usage;
		this.webNavigator = options.webNavigator;
		this.webContentCheck = options.webContentCheck;
		this.knowledgeSearch = options.knowledgeSearch;
		this.webSearchReviewer = options.webSearchReviewer;
		this.createAccessAdapter =
			options.createAccessAdapter ??
			((userId) => new WorkerAgenticChatToolAccessAdapter({ client: this.client, userId }));
		this.createCalendarPort =
			options.createCalendarPort ??
			((userId) => createWorkerAgenticChatCalendarReadPort({ client: this.client, userId }));
		this.emailSearchProvenance = options.emailSearchProvenance;
		const emailScanLedger =
			options.emailScanLedger === undefined
				? defaultEmailScanLedger(this.client)
				: options.emailScanLedger;
		const emailRelevanceDecider = options.emailRelevanceDecider ?? null;
		this.createEmailPort =
			options.createEmailPort ??
			((userId, turn) =>
				createWorkerAgenticChatEmailReadPort({
					client: this.client,
					userId,
					options: {
						scan: {
							decider: emailRelevanceDecider,
							ledger: emailScanLedger,
							loadProjectBrief: (projectId, signal) =>
								loadEmailScanProjectBrief(
									this.client as unknown as ContextFinderReadClient,
									projectId,
									signal
								),
							usage: {
								operationType: 'agentic_chat_email_scan',
								userId,
								chatSessionId: turn.sessionId,
								metadata: { turnRunId: turn.turnRunId }
							},
							onLedgerWriteError: (error) =>
								console.warn('[AgenticChat] email scan ledger write failed', {
									error: error instanceof Error ? error.message : String(error)
								})
						}
					}
				}));
		this.embeddings = options.embeddings ?? createWorkerEmbeddingsPortFromEnv();
		this.pdfPageVision =
			options.pdfPageVision === null
				? undefined
				: (options.pdfPageVision ?? createWorkerPdfPageVisionFromEnv());
		this.documentDrafter =
			options.documentDrafter === null
				? undefined
				: (options.documentDrafter ?? createWorkerDocumentDrafterFactoryFromEnv());
		// A caller that supplies its own drafter (a test) gets checkers only if it supplies them.
		this.documentDraftCheckers =
			options.documentDraftCheckers === null
				? undefined
				: (options.documentDraftCheckers ??
					(options.documentDrafter === undefined
						? createWorkerDocumentDraftCheckersFactoryFromEnv()
						: undefined));
		this.artifactWriter =
			options.artifactWriter === null
				? undefined
				: (options.artifactWriter ?? createWorkerArtifactWriterFactoryFromEnv());
		this.verifyArchiveState =
			options.verifyArchiveState ??
			((input) =>
				readGatewayArchiveState({
					admin: this.client as never,
					userId: input.userId,
					signal: input.signal,
					targets: input.targets,
					scope: {
						mode: 'read_only',
						...(input.projectId ? { project_ids: [input.projectId] } : {})
					}
				}));
	}

	async execute(
		input: Parameters<AgenticChatReadToolPortV1['execute']>[0]
	): ReturnType<AgenticChatReadToolPortV1['execute']> {
		const toolName = input.toolName;
		if (!isAgenticChatProductionReadToolNameV1(toolName)) {
			throw providerError('read_tool_not_allowlisted', 'permanent');
		}
		const webResearchTool = AGENTIC_CHAT_WEB_RESEARCH_TOOL_NAMES_V1.includes(
			toolName as (typeof AGENTIC_CHAT_WEB_RESEARCH_TOOL_NAMES_V1)[number]
		);
		// Mailbox search is authorized per query by the Jev provenance judge.
		// Public web research uses request-specific authorization regardless of
		// private reads.
		const egressTool = isAgenticChatWebEgressToolName(toolName);
		const turnRunId = input.executionInput.claim.turnRunId;
		const standardControlTool = isAgenticChatStandardControlToolNameV1(toolName);
		const sharedReadTool = isAgenticChatSharedReadToolNameV1(toolName);
		const reviewControlTool = isWorkerReviewControlToolNameV1(toolName);
		const knowledgeSearchTool = isKnowledgeSearchToolName(toolName);
		// An outside hop searches and reads the web: it gets the web deadline.
		const longRunningTool = webResearchTool || toolName === EXPLORE_KNOWLEDGE_TOOL_NAME;
		const toolTimeoutMs =
			toolName === DOCUMENT_CHANGES_TOOL_NAME || toolName === ARTIFACT_TOOL_NAME
				? Math.max(this.timeoutMs, AGENTIC_CHAT_DOCUMENT_DRAFTS_TOOL_TIMEOUT_MS)
				: longRunningTool
					? this.webResearchTimeoutMs
					: this.timeoutMs;
		const turnSecurityState =
			egressTool || sharedReadTool || knowledgeSearchTool
				? this.turnSecurityStateFor(input.executionInput.claim.userId, turnRunId)
				: null;
		let reviewRequired = false;
		let mailboxReviewRequired = false;
		let webArguments = input.arguments;
		if (toolName === 'web_search') {
			const normalized = normalizeAgenticChatWebSearchArguments(input.arguments);
			if (!normalized)
				throw providerError('read_tool_egress_provenance_required', 'permanent');
			webArguments = normalized;
		}
		if (egressTool) {
			if (!turnSecurityState) {
				throw providerError('read_tool_egress_security_capacity_exceeded', 'permanent');
			}
			// A Gmail query reaches only the user's own mailbox, so earlier private
			// reads no longer block it; the Jev provenance check below decides
			// whether the query serves what the user asked for.
			const provenance = evaluateAgenticChatWebEgressProvenance({
				toolName,
				arguments: webArguments,
				userMessage: String(input.executionInput.requestPayload.message ?? ''),
				knownResearchUrl: turnSecurityState.webUrls.allowsVisit(input.arguments.url)
			});
			if (!provenance.allowed) {
				if (provenance.reason === 'search_review_required') reviewRequired = true;
				else if (provenance.reason === 'mailbox_review_required')
					mailboxReviewRequired = true;
				else throw providerError('read_tool_egress_provenance_required', 'permanent');
			}
		}
		if (toolName === WEB_NAVIGATE_TOOL_NAME) {
			// Only the start URL, goal, and page budget reach the navigator.
			webArguments = { url: input.arguments.url ?? null, goal: input.arguments.goal ?? null };
			if (typeof input.arguments.max_pages === 'number')
				webArguments.max_pages = input.arguments.max_pages;
		}
		if (toolName === 'web_visit') {
			// Do not forward extra model-authored fields to the HTTP adapter.
			webArguments = { url: input.arguments.url ?? null };
			if (typeof input.arguments.max_chars === 'number')
				webArguments.max_chars = Math.max(
					1_000,
					Math.min(12_000, Math.floor(input.arguments.max_chars))
				);
			if (typeof input.arguments.prefer_language === 'string')
				webArguments.prefer_language = input.arguments.prefer_language;
		}
		throwIfAborted(input.signal);
		if (input.toolName === PROJECT_OVERVIEW_TOOL_NAME) {
			// Pre-swap context guard, kept exactly where it observably applied
			// before: only get_project_overview ever reached it (every other
			// name threw read_tool_not_allowlisted first). The shared tools
			// take explicit arguments and never read the session context, so
			// the guard stays validation-only.
			const context = requireRecord(input.executionInput.requestPayload.context);
			const contextProjectId = canonicalUuidOrNull(context.projectId);
			if (
				(context.type === 'project' || context.type === 'ontology') &&
				contextProjectId === null
			) {
				throw providerError('read_tool_context_invalid', 'permanent');
			}
		}
		const sharedContext: AgenticChatSharedReadContextV1 | null = sharedReadTool
			? {
					client: this.client,
					// The worker reads with a service-role client, so the claim's
					// userId is the only identity the shared tools can authorize
					// external (calendar/email) reads against.
					userId: input.executionInput.claim.userId,
					timezone: await this.turnTimezoneFor(
						input.executionInput.claim.userId,
						turnRunId
					),
					access: this.turnAccessFor(input.executionInput.claim.userId, turnRunId),
					calendar: this.turnCalendarPortFor(
						input.executionInput.claim.userId,
						turnRunId
					),
					email: this.turnEmailPortFor(input.executionInput.claim.userId, turnRunId, {
						turnRunId,
						sessionId: input.executionInput.claim.sessionId
					}),
					embeddings: this.embeddings,
					...(this.pdfPageVision ? { pdfPageVision: this.pdfPageVision } : {}),
					...(this.documentDrafter && toolName === DOCUMENT_CHANGES_TOOL_NAME
						? this.documentDraftPorts({
								userId: input.executionInput.claim.userId,
								sessionId: input.executionInput.claim.sessionId,
								turnRunId,
								projectId: focusProjectIdFromRequest(
									input.executionInput.requestPayload
								)
							})
						: {}),
					...(this.artifactWriter && toolName === ARTIFACT_TOOL_NAME
						? {
								artifactWriter: this.artifactWriter({
									userId: input.executionInput.claim.userId,
									sessionId: input.executionInput.claim.sessionId,
									turnRunId,
									projectId: focusProjectIdFromRequest(
										input.executionInput.requestPayload
									)
								})
							}
						: {}),
					focusProjectId: focusProjectIdFromRequest(input.executionInput.requestPayload),
					// read_saved_text (tasker 178) reads only this chat's saved texts, for this
					// user. From the claim, never from a model argument.
					chatSessionId: input.executionInput.claim.sessionId,
					// The card rail: the row this call persists under is the card's id.
					...(input.toolExecutionId
						? {
								proposal: {
									toolExecutionId: input.toolExecutionId,
									sessionId: input.executionInput.claim.sessionId,
									turnRunId,
									startDuplicateCheck: (projectIds: readonly string[]) =>
										this.startProposalDuplicateCheck(
											input.executionInput.claim.userId,
											projectIds
										)
								}
							}
						: {})
				}
			: null;
		const startedAt = this.now();
		let rawResult: Record<string, unknown>;
		try {
			rawResult = await runWithAbortableDeadline({
				parentSignal: input.signal,
				timeoutMs: toolTimeoutMs,
				createTimeoutError: () =>
					new AgenticChatProviderExecutionError(
						'read_tool_timeout',
						'transient_infra',
						`Agentic Chat read tool exceeded its ${toolTimeoutMs}ms deadline`
					),
				run: async (deadlineSignal) => {
					if (standardControlTool) {
						const execution = executeAgenticChatStandardControlToolV1({
							toolName,
							arguments: input.arguments
						});
						if (!execution.success) throw new Error(execution.error);
						return execution.result;
					}
					if (sharedReadTool) {
						if (mailboxReviewRequired) {
							await this.authorizeMailboxSearch(
								input,
								turnSecurityState!,
								deadlineSignal
							);
						}
						return executeAgenticChatSharedReadToolV1({
							toolName,
							context: { ...sharedContext!, signal: deadlineSignal },
							arguments: input.arguments
						});
					}
					if (reviewControlTool) {
						const result = await WORKER_REVIEW_CONTROL_TOOL_RUNNERS_V1[toolName](
							input.arguments
						);
						const expectation =
							toolName === APPROVE_MUTATION_BATCH_REVIEW_TOOL_NAME
								? parseRequestExpectation(result.request_expectation)
								: null;
						const targets = expectation ? getRequestArchiveTargets(expectation) : [];
						if (!targets.length) return result;
						// Server-only result metadata, never an actor/reviewer argument.
						// Failure supplies no no-op credit; approved writes retain their
						// normal independent authorization and execution checks.
						const verification = await this.verifyArchiveState({
							userId: input.executionInput.claim.userId,
							projectId: focusProjectIdFromRequest(
								input.executionInput.requestPayload
							),
							targets,
							signal: deadlineSignal
						}).catch(() => ({
							version: 1 as const,
							status: 'unavailable' as const,
							targets: []
						}));
						return { ...result, archive_postconditions: verification };
					}
					if (knowledgeSearchTool) {
						if (!this.knowledgeSearch) {
							throw new AgenticChatProviderExecutionError(
								'read_tool_execution_failed',
								'transient_infra',
								`Agentic Chat ${toolName} is not configured`
							);
						}
						const claim = input.executionInput.claim;
						const context = {
							userId: claim.userId,
							chatSessionId: claim.sessionId,
							turnRunId: claim.turnRunId,
							signal: deadlineSignal,
							...(input.onProgress
								? {
										onStep: (
											searchStep: Parameters<
												typeof describeKnowledgeSearchStep
											>[0]
										) =>
											input.onProgress?.(
												describeKnowledgeSearchStep(searchStep)
											)
									}
								: {}),
							// What the user ticked for this message, from the section web
							// admission built: a hop that names no entry is counted from these.
							selectedEntityIds: (
								readKnowledgeSelectionSection(
									input.executionInput.artifact?.prepared?.promptSections
								)?.entities ?? []
							).map((entry) => entry.entity_id),
							// Every query an outside hop sends gets the review a web_search gets.
							// A saturated worker has no per-turn state to cache reviews or
							// record taint in, so an outside hop fails closed the way
							// web_search does; an inside-only find never calls this.
							authorizeQuery: async (query: string) => {
								if (!turnSecurityState)
									throw providerError(
										'read_tool_egress_security_capacity_exceeded',
										'permanent'
									);
								return this.authorizeKnowledgeSearchQuery(
									input,
									turnSecurityState,
									query,
									deadlineSignal
								);
							},
							usageMetadata: {
								turnRunId: claim.turnRunId,
								streamRunId: input.executionInput.streamRunId,
								clientTurnId: input.executionInput.clientTurnId,
								providerToolCallId: input.providerToolCallId
							}
						};
						return requireResultRecord(
							toolName === EXPLORE_KNOWLEDGE_TOOL_NAME
								? await this.knowledgeSearch.explore(input.arguments, context)
								: await this.knowledgeSearch.find(input.arguments, context)
						);
					}
					if (input.toolName === WEB_NAVIGATE_TOOL_NAME) {
						if (!this.webNavigator) {
							throw new AgenticChatProviderExecutionError(
								'read_tool_execution_failed',
								'transient_infra',
								'Agentic Chat web_navigate is not configured'
							);
						}
						const claim = input.executionInput.claim;
						const navigated = requireResultRecord(
							await this.webNavigator.navigate(webArguments, {
								signal: deadlineSignal,
								...(input.onProgress
									? {
											onStep: (navigationStep) =>
												input.onProgress?.(
													describeWebNavigationStep(navigationStep)
												)
										}
									: {}),
								usage: {
									operationType: 'agentic_chat_web_navigation',
									userId: claim.userId,
									chatSessionId: claim.sessionId,
									// UsageLogger lifts these ids onto the row, so
									// navigation cost counts toward the turn.
									metadata: {
										turnRunId: claim.turnRunId,
										streamRunId: input.executionInput.streamRunId,
										clientTurnId: input.executionInput.clientTurnId,
										providerToolCallId: input.providerToolCallId
									}
								}
							})
						);
						return this.flagWebContent(
							'web_navigate',
							navigated,
							input,
							deadlineSignal
						);
					}
					const executeWebResearch =
						input.toolName === 'web_search'
							? this.webResearch?.search
							: this.webResearch?.visit;
					if (!executeWebResearch) {
						throw new AgenticChatProviderExecutionError(
							'read_tool_execution_failed',
							'transient_infra',
							`Agentic Chat ${input.toolName} is not configured`
						);
					}
					if (reviewRequired) {
						if (!this.webSearchReviewer || !input.processingToken)
							throw providerError(
								'read_tool_research_review_unavailable',
								'transient_infra'
							);
						const state = turnSecurityState!;
						const key = canonicalizeAgenticChatJson(webArguments);
						let review = state.searchReviews.get(key);
						if (!review) {
							// reviewIndex counts web reviews started, so evicting failures
							// below cannot lift the cap; size still covers mailbox reviews.
							if (state.searchReviews.size >= 32 || state.reviewIndex >= 32)
								throw providerError(
									'read_tool_egress_security_capacity_exceeded',
									'permanent'
								);
							const started = this.webSearchReviewer.authorize({
								arguments: webArguments,
								executionInput: input.executionInput,
								processingToken: input.processingToken,
								reviewIndex: ++state.reviewIndex,
								signal: deadlineSignal
							});
							review = started;
							state.searchReviews.set(key, started);
							// A review that failed to reach a verdict is not a verdict:
							// drop it so a later identical search gets a fresh review
							// instead of the cached failure. Denials stay cached.
							started.catch(() => {
								if (state.searchReviews.get(key) === started)
									state.searchReviews.delete(key);
							});
						}
						if (!(await review))
							throw providerError(
								'read_tool_egress_provenance_required',
								'permanent'
							);
					}
					throwIfAborted(deadlineSignal);
					const startedAt = Date.now();
					const researched = requireResultRecord(
						await executeWebResearch(webArguments, deadlineSignal)
					);
					// Only a search that reached Tavily carries a charge (cache hits are free).
					const charge =
						input.toolName === 'web_search' ? readPaidToolCharge(researched) : null;
					if (charge) {
						const claim = input.executionInput.claim;
						void logTavilyCharge(
							this.usage,
							{
								model:
									charge.provider === 'serper'
										? 'serper/search'
										: `tavily/search-${charge.credits === 1 ? 'basic' : 'advanced'}`,
								provider: charge.provider,
								credits: charge.credits,
								costUsd: charge.cost_usd,
								providerRequestId: charge.provider_request_id ?? null,
								source: charge.source
							},
							{
								operationType: 'agentic_chat_web_search',
								userId: claim.userId,
								chatSessionId: claim.sessionId,
								turnRunId: claim.turnRunId,
								startedAt,
								metadata: {
									streamRunId: input.executionInput.streamRunId,
									clientTurnId: input.executionInput.clientTurnId,
									providerToolCallId: input.providerToolCallId
								}
							}
						);
					}
					return this.flagWebContent(
						input.toolName === 'web_search' ? 'web_search' : 'web_visit',
						researched,
						input,
						deadlineSignal
					);
				}
			});
		} catch (error) {
			// Deadline and envelope errors pass through untouched, as do parent
			// abort reasons; everything the shared implementations throw
			// (argument validation, access denial, database failures) maps to
			// the read_tool_execution_failed vocabulary the envelope always had.
			if (error instanceof AgenticChatProviderExecutionError) throw error;
			if (input.signal.aborted) throw error;
			throw new AgenticChatProviderExecutionError(
				'read_tool_execution_failed',
				knowledgeSearchTool
					? // An argument the model can correct is replayed to it; anything else is not.
						error instanceof GuidedSearchError
						? 'permanent'
						: 'unknown'
					: readToolFailureClass(error, webResearchTool),
				canonicalError(error)
			);
		}
		throwIfAborted(input.signal);

		const canonical = canonicalizeAgenticChatJson(rawResult as JsonValue);
		if (Buffer.byteLength(canonical, 'utf8') > MAX_RESULT_BYTES) {
			throw providerError('read_tool_result_too_large', 'permanent');
		}
		const parsed = JSON.parse(canonical) as unknown;
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			throw providerError('read_tool_result_invalid', 'unknown');
		}
		const payload = parsed as JsonObject;
		if (turnSecurityState && toolName === 'web_search')
			turnSecurityState.webUrls.observeSearchResult(payload);
		if (turnSecurityState && toolName === 'web_visit')
			turnSecurityState.webUrls.observeVisitResult(payload);
		if (turnSecurityState && toolName === WEB_NAVIGATE_TOOL_NAME)
			turnSecurityState.webUrls.observeNavigationResult(payload);
		// Pages an outside hop read came from its own reviewed searches: a later web_visit in
		// this turn may open them, like any search result.
		if (turnSecurityState && toolName === EXPLORE_KNOWLEDGE_TOOL_NAME) {
			const explored = requireOptionalRecord(payload.knowledge_explore);
			if (explored && Array.isArray(explored.pages))
				turnSecurityState.webUrls.observeSearchResult({ results: explored.pages });
		}
		// Control decisions record their author on the durable row so a reviewer
		// veto is never mistaken for acting-model hesitation after the fact.
		if (input.decidedBy && isAgenticChatControlToolNameV1(input.toolName)) {
			payload.decided_by = input.decidedBy;
		}

		const affectedEntities: JsonObject[] = [];
		if (input.toolName === PROJECT_OVERVIEW_TOOL_NAME) {
			// The project payload still needs an identity fence, but legacy read
			// persistence does not infer affected entities from read results and
			// search telemetry intentionally ignores non-search overview tools.
			const project = requireOptionalRecord(payload.project);
			if (project !== null) {
				const affectedProjectId = canonicalUuidOrNull(project.id);
				const expectedProjectId = canonicalUuidOrNull(input.arguments.project_id);
				if (
					affectedProjectId === null ||
					(expectedProjectId !== null && affectedProjectId !== expectedProjectId)
				) {
					throw providerError('read_tool_result_invalid', 'unknown');
				}
			}
		}
		// Shared runtime derivation (searchTelemetryColumns): search tools count
		// their primary result array, everything else records no evidence.
		const telemetry = searchTelemetryColumns({
			toolName: input.toolName,
			success: true,
			result: payload
		});
		const duration = Math.min(2_147_483_647, Math.max(0, Math.floor(this.now() - startedAt)));
		// `get_email_message` and `search_email_messages` both reach mailbox
		// content, so a later mailbox search in the same turn is refused; the three
		// content-free email account tools deliberately do not taint.
		if (
			turnSecurityState &&
			(contributesPrivateContentTaint(input.toolName) || knowledgeSearchTool)
		) {
			turnSecurityState.privateContentRead = true;
		}

		return {
			result: payload,
			executionTimeMs: duration,
			tokensConsumed: null,
			affectedEntities,
			// Per-tool category from the shared TOOL_METADATA ('search' for the
			// list/search reads, 'read' for detail/overview reads, 'utility' for
			// get_field_info). The hosted chat_tool_executions constraint was widened
			// and verified before the worker catalog admitted these categories.
			toolCategory: TOOL_METADATA[input.toolName]?.category ?? null,
			resultCount: telemetry.result_count,
			zeroResult: telemetry.zero_result,
			// A clarification, or a proposal card waiting for the user's click.
			requiresUserAction:
				input.toolName === REQUEST_TURN_CLARIFICATION_TOOL_NAME ||
				(sharedReadTool && isProposalCardResult(payload))
		};
	}

	/**
	 * Starts (or reuses) the quick duplicate check a proposal card shows, with
	 * the first project as the run's root. Bounded so a slow start never holds
	 * the card: on timeout or failure the card shows without the strip. A start
	 * that lands after the timeout is reused by the next same-set check.
	 */
	private async startProposalDuplicateCheck(
		userId: string,
		projectIds: readonly string[]
	): Promise<ProposalDuplicateCheckRefV1 | null> {
		const rootProjectId = projectIds[0]?.toLowerCase();
		if (!rootProjectId) return null;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const timeout = new Promise<null>((resolve) => {
			timer = setTimeout(() => resolve(null), this.duplicateCheckTimeoutMs);
		});
		const start = async () => {
			// The proposal tool already resolved the actor, so this is the cached value.
			const actorId = await this.accessAdapterFor(userId)
				.getActorId()
				.catch(() => null);
			return this.startConsolidationCheck({
				admin: this.client,
				userId,
				actorId,
				projectIds
			});
		};
		try {
			const started = await Promise.race([start().catch(() => null), timeout]);
			return started?.ok ? { run_id: started.run_id, root_project_id: rootProjectId } : null;
		} finally {
			if (timer) clearTimeout(timer);
		}
	}

	/**
	 * Jev decides whether this Gmail query serves the user's latest message.
	 * One decision per distinct query per turn (pagination reuses it); a Jev
	 * failure refuses the search, and the refusal steers the model to
	 * scan_email_inbox, which sends no model-written text to Gmail.
	 */
	/**
	 * May this web search leave the worker? The same rule a `web_search` call gets: a query the
	 * user wrote out passes; any other goes to the isolated search reviewer. Cached per turn,
	 * and a review that could not reach a verdict throws (the hop fails, nothing is searched).
	 */
	private async authorizeKnowledgeSearchQuery(
		input: Parameters<AgenticChatReadToolPortV1['execute']>[0],
		state: TurnSecurityState,
		query: string,
		signal: AbortSignal
	): Promise<boolean> {
		const normalized = normalizeAgenticChatWebSearchArguments({ query });
		if (!normalized) return false;
		const provenance = evaluateAgenticChatWebEgressProvenance({
			toolName: 'web_search',
			arguments: normalized,
			userMessage: String(input.executionInput.requestPayload.message ?? ''),
			knownResearchUrl: false
		});
		if (provenance.allowed) return true;
		if (provenance.reason !== 'search_review_required') return false;
		if (!this.webSearchReviewer || !input.processingToken)
			throw providerError('read_tool_research_review_unavailable', 'transient_infra');
		const key = canonicalizeAgenticChatJson(normalized);
		let review = state.searchReviews.get(key);
		if (!review) {
			if (state.searchReviews.size >= 32 || state.reviewIndex >= 32)
				throw providerError('read_tool_egress_security_capacity_exceeded', 'permanent');
			review = this.webSearchReviewer.authorize({
				arguments: normalized,
				executionInput: input.executionInput,
				processingToken: input.processingToken,
				reviewIndex: ++state.reviewIndex,
				signal
			});
			state.searchReviews.set(key, review);
		}
		try {
			return await review;
		} catch (error) {
			if (state.searchReviews.get(key) === review) state.searchReviews.delete(key);
			throw error;
		}
	}

	private async authorizeMailboxSearch(
		input: Parameters<AgenticChatReadToolPortV1['execute']>[0],
		state: TurnSecurityState,
		signal: AbortSignal
	): Promise<void> {
		if (!this.emailSearchProvenance) {
			throw providerError('read_tool_egress_provenance_required', 'permanent');
		}
		const query = typeof input.arguments.query === 'string' ? input.arguments.query.trim() : '';
		const key = `mailbox:${query}`;
		let review = state.searchReviews.get(key);
		if (!review) {
			if (state.searchReviews.size >= 32)
				throw providerError('read_tool_egress_security_capacity_exceeded', 'permanent');
			const claim = input.executionInput.claim;
			const started = this.emailSearchProvenance
				.authorize({
					userMessage: String(input.executionInput.requestPayload.message ?? ''),
					query,
					signal,
					usage: {
						operationType: 'agentic_chat_email_search_provenance',
						userId: claim.userId,
						chatSessionId: claim.sessionId,
						metadata: { turnRunId: claim.turnRunId }
					}
				})
				.then((decision) => {
					// A fail-closed timeout/abort has no verdict to reuse. Keep real
					// approvals and denials, but let the next attempt retry a failure.
					if (decision.probability === null && state.searchReviews.get(key) === started)
						state.searchReviews.delete(key);
					return decision.allowed;
				});
			review = started;
			state.searchReviews.set(key, started);
			void started.catch(() => {
				if (state.searchReviews.get(key) === started) state.searchReviews.delete(key);
			});
		}
		if (!(await review))
			throw providerError('read_tool_egress_provenance_required', 'permanent');
	}

	/** The drafter and, when there are any, the checkers for one propose_document_changes call. */
	private documentDraftPorts(usage: WorkerDocumentDraftUsage) {
		return {
			documentDrafter: this.documentDrafter!(usage),
			...(this.documentDraftCheckers
				? { documentDraftCheckers: this.documentDraftCheckers(usage) }
				: {})
		};
	}

	private accessAdapterFor(userId: string): AgenticChatToolAccessPortV1 {
		const cached = this.accessAdapters.get(userId);
		if (cached) return cached;
		if (this.accessAdapters.size >= 256) {
			this.accessAdapters.clear();
		}
		const created = this.createAccessAdapter(userId);
		this.accessAdapters.set(userId, created);
		return created;
	}

	prepareTurnToolBatchSecurity(input: {
		userId: string;
		turnRunId: string;
		toolNames: readonly string[];
	}): void {
		// A batch that may write (anything that is not an allowlisted read) can
		// change membership or delete a project: its reads re-check access, and
		// nothing they learn is remembered past it.
		this.turnAccessFor(input.userId, input.turnRunId).beginToolBatch(
			input.toolNames.some((toolName) => !isAgenticChatProductionReadToolNameV1(toolName))
		);
		// An egress tool never pre-taints on its own behalf; otherwise
		// `search_email_messages` would block itself the moment it was scheduled.
		// Its own result still taints once it completes.
		const scheduledPrivateRead = input.toolNames.some(
			(toolName) =>
				contributesPrivateContentTaint(toolName) &&
				!isAgenticChatWebEgressToolName(toolName)
		);
		if (!scheduledPrivateRead) return;
		// Treat a scheduled private read as tainted before concurrent execution.
		// Failing closed even when that read later errors avoids an ordering race.
		const state = this.turnSecurityStateFor(input.userId, input.turnRunId);
		if (state) state.privateContentRead = true;
	}

	completeTurnSecurityState(userId: string, turnRunId: string): void {
		this.turnSecurityStates.delete(this.turnSecurityStateKey(userId, turnRunId));
		this.turnTimezones.delete(this.turnSecurityStateKey(userId, turnRunId));
		this.turnAccess.delete(this.turnSecurityStateKey(userId, turnRunId));
		this.turnCalendarPorts.delete(this.turnSecurityStateKey(userId, turnRunId));
		// Dropping the email port also drops the turn's email call cap, character
		// budget, and the set of message ids search authorized this turn.
		this.turnEmailPorts.delete(this.turnSecurityStateKey(userId, turnRunId));
	}

	/** One project-access memo per (user, turn), memoized like the calendar port. */
	private turnAccessFor(userId: string, turnRunId: string): WorkerTurnAgenticChatToolAccess {
		const now = this.securityNow();
		for (const [candidateId, entry] of this.turnAccess) {
			if (entry.expiresAt <= now) this.turnAccess.delete(candidateId);
		}
		const stateKey = this.turnSecurityStateKey(userId, turnRunId);
		const existing = this.turnAccess.get(stateKey);
		if (existing) {
			existing.expiresAt = now + this.turnSecurityStateTtlMs;
			return existing.access;
		}
		const access = new WorkerTurnAgenticChatToolAccess(this.accessAdapterFor(userId));
		// A saturated worker stops caching rather than growing the map.
		if (this.turnAccess.size < this.maxTurnSecurityStates) {
			this.turnAccess.set(stateKey, { expiresAt: now + this.turnSecurityStateTtlMs, access });
		}
		return access;
	}

	/**
	 * One calendar port per (user, turn), memoized like the timezone so the many
	 * tool calls of a turn share the same lazily composed provider services.
	 */
	private turnCalendarPortFor(userId: string, turnRunId: string): AgenticChatCalendarReadPortV1 {
		const now = this.securityNow();
		for (const [candidateId, entry] of this.turnCalendarPorts) {
			if (entry.expiresAt <= now) this.turnCalendarPorts.delete(candidateId);
		}
		const stateKey = this.turnSecurityStateKey(userId, turnRunId);
		const existing = this.turnCalendarPorts.get(stateKey);
		if (existing) {
			existing.expiresAt = now + this.turnSecurityStateTtlMs;
			return existing.port;
		}
		const port = this.createCalendarPort(userId);
		if (this.turnCalendarPorts.size < this.maxTurnSecurityStates) {
			this.turnCalendarPorts.set(stateKey, {
				expiresAt: now + this.turnSecurityStateTtlMs,
				port
			});
		}
		return port;
	}

	/** One email port per (user, turn), memoized exactly like the calendar port. */
	private turnEmailPortFor(
		userId: string,
		turnRunId: string,
		turn: { turnRunId: string; sessionId: string }
	): AgenticChatEmailReadPortV1 {
		const now = this.securityNow();
		for (const [candidateId, entry] of this.turnEmailPorts) {
			if (entry.expiresAt <= now) this.turnEmailPorts.delete(candidateId);
		}
		const stateKey = this.turnSecurityStateKey(userId, turnRunId);
		const existing = this.turnEmailPorts.get(stateKey);
		if (existing) {
			existing.expiresAt = now + this.turnSecurityStateTtlMs;
			return existing.port;
		}
		const port = this.createEmailPort(userId, turn);
		if (this.turnEmailPorts.size < this.maxTurnSecurityStates) {
			this.turnEmailPorts.set(stateKey, {
				expiresAt: now + this.turnSecurityStateTtlMs,
				port
			});
		}
		return port;
	}

	/**
	 * Resolves `users.timezone` at most once per (user, turn). The promise is
	 * memoized rather than the value so concurrent tool calls in the same round
	 * share a single query instead of racing three of them.
	 */
	private turnTimezoneFor(userId: string, turnRunId: string): Promise<string | null> {
		const now = this.securityNow();
		for (const [candidateId, entry] of this.turnTimezones) {
			if (entry.expiresAt <= now) this.turnTimezones.delete(candidateId);
		}
		const stateKey = this.turnSecurityStateKey(userId, turnRunId);
		const existing = this.turnTimezones.get(stateKey);
		if (existing) {
			existing.expiresAt = now + this.turnSecurityStateTtlMs;
			return existing.timezone;
		}
		// resolveUserCivilTimezone never rejects — it returns null when the row
		// is missing, unreadable, or carries an invalid zone.
		const timezone = resolveUserCivilTimezone(this.client, userId);
		// Share the security-state ceiling so a saturated worker stops caching
		// rather than growing an unbounded second map.
		if (this.turnTimezones.size < this.maxTurnSecurityStates) {
			this.turnTimezones.set(stateKey, {
				expiresAt: now + this.turnSecurityStateTtlMs,
				timezone
			});
		}
		return timezone;
	}

	private turnSecurityStateKey(userId: string, turnRunId: string): string {
		return `${userId}:${turnRunId}`;
	}

	private turnSecurityStateFor(userId: string, turnRunId: string): TurnSecurityState | null {
		const now = this.securityNow();
		for (const [candidateId, state] of this.turnSecurityStates) {
			if (state.expiresAt <= now) this.turnSecurityStates.delete(candidateId);
		}
		const stateKey = this.turnSecurityStateKey(userId, turnRunId);
		const existing = this.turnSecurityStates.get(stateKey);
		if (existing) {
			existing.expiresAt = now + this.turnSecurityStateTtlMs;
			return existing;
		}
		let userStateCount = 0;
		for (const state of this.turnSecurityStates.values()) {
			if (state.userId === userId) userStateCount += 1;
		}
		if (userStateCount >= this.maxTurnSecurityStatesPerUser) return null;
		// Never clear active taint to make room. A saturated worker fails new web
		// egress closed until an existing state expires.
		if (this.turnSecurityStates.size >= this.maxTurnSecurityStates) return null;
		const created: TurnSecurityState = {
			userId,
			privateContentRead: false,
			webUrls: createAgentRunWebUrlCapabilityLedger(),
			searchReviews: new Map(),
			reviewIndex: 0,
			expiresAt: now + this.turnSecurityStateTtlMs
		};
		this.turnSecurityStates.set(stateKey, created);
		return created;
	}

	private readonly webResearch: WebResearchPort | undefined;
	private readonly usage: TavilyUsageLogger | undefined;
	private readonly webNavigator: WebNavigatePort | undefined;
	private readonly webContentCheck: WebContentCheck | undefined;

	/**
	 * Ask the decision model whether the web text a tool is about to return has anything
	 * written to steer an AI. A page that trips is kept and marked (`content_warnings`), and
	 * the person sees it in the work log. The check is extra: if it cannot run, the result
	 * goes back as it was.
	 */
	private async flagWebContent(
		tool: 'web_search' | 'web_visit' | 'web_navigate',
		result: Record<string, unknown>,
		input: {
			executionInput: {
				claim: { userId: string; sessionId: string; turnRunId: string };
				streamRunId: string;
				clientTurnId: string;
			};
			providerToolCallId: string;
			onProgress?: (progress: { message: string; data: Record<string, string> }) => void;
		},
		signal: AbortSignal
	): Promise<Record<string, unknown>> {
		if (!this.webContentCheck) return result;
		try {
			const claim = input.executionInput.claim;
			const checked = await checkWebToolResult(tool, result, this.webContentCheck, {
				userId: claim.userId,
				chatSessionId: claim.sessionId,
				metadata: {
					turnRunId: claim.turnRunId,
					streamRunId: input.executionInput.streamRunId,
					clientTurnId: input.executionInput.clientTurnId,
					providerToolCallId: input.providerToolCallId
				},
				signal
			});
			for (const verdict of checked.flagged)
				input.onProgress?.(describeWebContentFlag(verdict.url));
			return checked.result;
		} catch {
			return result;
		}
	}
	private readonly knowledgeSearch: KnowledgeSearchPort | undefined;
	private readonly emailSearchProvenance: EmailSearchProvenanceJudge | undefined;
	private readonly webSearchReviewer: AgenticChatWebSearchReviewPort | undefined;
}

/**
 * Failure-class mapping for errors thrown by the shared read implementations.
 * Database/PostgREST failures carry a string `code` and map to 'unknown' (the
 * legacy gateway surfaced them as INTERNAL -> 'unknown'); plain Errors are the
 * shared logic's own argument validation and access denials -> 'permanent'.
 */
function sharedToolFailureClass(error: unknown): 'permanent' | 'unknown' {
	if (
		error &&
		typeof error === 'object' &&
		typeof (error as { code?: unknown }).code === 'string'
	) {
		return 'unknown';
	}
	return 'permanent';
}

function readToolFailureClass(
	error: unknown,
	webResearchTool: boolean
): 'permanent' | 'transient_infra' | 'unknown' {
	if (!webResearchTool) return sharedToolFailureClass(error);
	if (error instanceof WebResearchPortError) {
		return error.code === 'VALIDATION_ERROR' ? 'permanent' : 'transient_infra';
	}
	return 'transient_infra';
}

function requireResultRecord(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new WebResearchPortError('Web research result is not an object');
	}
	return value as Record<string, unknown>;
}

/**
 * The project a project-scoped turn is about, from the admitted request context
 * (never a model argument). Admission already checked the user's access to it.
 */
function focusProjectIdFromRequest(requestPayload: unknown): string | null {
	const context = requireOptionalRecord(requireOptionalRecord(requestPayload)?.context);
	if (!context || (context.type !== 'project' && context.type !== 'ontology')) return null;
	return canonicalUuidOrNull(context.projectId);
}

/**
 * The scan cursor needs a server-side HMAC secret; it reuses the Gmail token
 * key the worker already holds for reading Gmail. Without it scans still run,
 * they just re-score mail an earlier scan already scored.
 */
function defaultEmailScanLedger(client: SupabaseClient<Database>): EmailScanLedger | null {
	const secret = process.env.PRIVATE_GMAIL_TOKEN_ENCRYPTION_KEY_V1?.trim();
	if (!secret) return null;
	return new SupabaseEmailScanLedger(
		client as unknown as ConstructorParameters<typeof SupabaseEmailScanLedger>[0],
		secret,
		{
			onError: (operation, error) =>
				console.warn('[AgenticChat] email scan ledger unavailable', {
					operation,
					error: error instanceof Error ? error.message : String(error)
				})
		}
	);
}

function canonicalUuidOrNull(value: unknown): string | null {
	return typeof value === 'string' && UUID_PATTERN.test(value) && value === value.toLowerCase()
		? value
		: null;
}

function requireRecord(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw providerError('read_tool_context_invalid', 'permanent');
	}
	return value as Record<string, unknown>;
}

function requireOptionalRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function canonicalError(value: unknown): string {
	const message =
		value instanceof Error
			? value.message
			: value &&
				  typeof value === 'object' &&
				  typeof (value as { message?: unknown }).message === 'string'
				? (value as { message: string }).message
				: String(value ?? '');
	return message.trim().slice(0, 2_000) || 'Agentic Chat read tool failed';
}

function providerError(
	code: string,
	failureClass: 'permanent' | 'transient_infra' | 'unknown'
): AgenticChatProviderExecutionError {
	return new AgenticChatProviderExecutionError(code, failureClass, code.replaceAll('_', ' '));
}
