// apps/web/src/lib/server/agent-call/mcp-connector.service.ts
import type { AgentCredentialReference } from '@buildos/shared-types';
import {
	PermissionRequestError,
	PermissionRequestService,
	scopedPermissionTools
} from './permission-requests.service';
// apps/web/src/lib/server/agent-call/mcp-connector.service.ts
import { json } from '@sveltejs/kit';
import {
	CLIENT_CAPABILITIES_META_KEY,
	createMcpHandler,
	inputRequired,
	isLegacyRequest,
	ProtocolError,
	ResourceNotFoundError,
	Server,
	type CallToolResult,
	type InputRequiredResult,
	type ListResourcesResult,
	type ListResourceTemplatesResult,
	type ListToolsResult,
	type ReadResourceResult
} from '@modelcontextprotocol/server';
import type {
	AgentCallScope,
	BuildosAgentProjectScopeMode,
	ExternalAgentCallerRecord
} from '@buildos/shared-types';
import {
	getSecurityRequestContext,
	logSecurityEventAsync,
	type SecurityEventLogOptions
} from '$lib/server/security-event-logger';
import {
	authenticateOAuthMcpRequest,
	mcpOAuthDiscovery,
	BUILDOS_CONNECTOR_PUBLIC_NAME,
	BUILDOS_MCP_SERVER_NAME,
	createMcpCallSession,
	loadVisibleProjectsForOAuth,
	OAuthConnectorError,
	protectedResourceMetadataUrl
} from './oauth-connector.service';
import { executeBuildosAgentGatewayTool } from './external-tool-gateway';
import { getPublicBuildosAgentTools } from './public-tool-registry';
import { getToolRegistry } from '@buildos/agentic-chat-runtime/catalog';
import { EXTERNAL_CUSTOM_OPS } from '@buildos/shared-agent-ops/gateway/op-execution-gateway';
import { normalizeGatewayOpName } from '$lib/services/agentic-chat/tools/registry/gateway-op-aliases';
import {
	extractAllowedOpsFromPolicy,
	extractProjectScopeModeFromPolicy,
	extractScopeModeFromPolicy,
	isWriteOp,
	normalizeProjectScopeMode,
	requiredScopeModeForOp
} from './agent-call-policy';
import { authenticateExternalAgentCaller, AgentCallAuthError } from './caller-auth';
import { resolveEffectiveAgentProjectScope } from './project-access.service';

type JsonRpcId = string | number | null;

type JsonRpcRequest = {
	jsonrpc?: '2.0';
	id?: JsonRpcId;
	method?: string;
	params?: Record<string, unknown>;
};

type JsonRpcResponse = {
	jsonrpc: '2.0';
	id: JsonRpcId;
	result?: unknown;
	error?: {
		code: number;
		message: string;
		data?: unknown;
	};
};

const MCP_PROTOCOL_VERSION = '2025-11-25';
const MCP_MODERN_PROTOCOL_VERSION = '2026-07-28';
const MCP_SERVER_INFO = {
	name: 'buildos',
	title: BUILDOS_MCP_SERVER_NAME,
	version: '2026-08-10'
} as const;

/**
 * Legacy MCP-Protocol-Version values accepted by the hand-rolled compatibility
 * path. Modern traffic is routed into the v2 SDK before this set is consulted.
 * When a legacy header is absent we keep backwards-compatible behavior; when it
 * is present but unrecognized we reject with HTTP 400.
 */
const SUPPORTED_MCP_PROTOCOL_VERSIONS = new Set([
	'2025-11-25',
	'2025-06-18',
	'2025-03-26',
	'2024-11-05',
	'2024-10-07'
]);

const MCP_CORS_ALLOW_HEADERS =
	'Content-Type, Authorization, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Session-Id';
const MCP_CORS_EXPOSE_HEADERS = 'WWW-Authenticate, MCP-Protocol-Version, Mcp-Session-Id';

/**
 * Browser origins permitted to make cross-origin MCP requests. `build-os.com`
 * and any `*.build-os.com` subdomain are allowed; localhost is allowed only when
 * the server itself is running on loopback (local dev). Requests with no `Origin`
 * header are server-side callers (Claude/OpenAI cloud connectors) and are always
 * permitted. This is the DNS-rebinding defense from the MCP security guidance.
 */
const MCP_ALLOWED_ORIGIN_EXACT = new Set(['https://build-os.com']);
const MCP_ALLOWED_ORIGIN_SUFFIX = '.build-os.com';

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isLoopbackHost(hostname: string): boolean {
	return (
		hostname === 'localhost' ||
		hostname === '127.0.0.1' ||
		hostname === '::1' ||
		hostname === '[::1]'
	);
}

export function isAllowedMcpOrigin(originHeader: string | null, serverOrigin: string): boolean {
	if (!originHeader) {
		// No browser Origin → non-browser/server-side caller. CORS does not apply.
		return true;
	}
	if (originHeader === serverOrigin) {
		return true;
	}
	if (MCP_ALLOWED_ORIGIN_EXACT.has(originHeader)) {
		return true;
	}

	let parsed: URL;
	try {
		parsed = new URL(originHeader);
	} catch {
		return false;
	}

	if (parsed.protocol === 'https:' && parsed.hostname.endsWith(MCP_ALLOWED_ORIGIN_SUFFIX)) {
		return true;
	}

	// Allow localhost browser clients (e.g. MCP Inspector) only in local dev,
	// inferred from the server's own origin being loopback.
	try {
		const server = new URL(serverOrigin);
		if (isLoopbackHost(server.hostname) && isLoopbackHost(parsed.hostname)) {
			return true;
		}
	} catch {
		/* fall through to deny */
	}

	return false;
}

/**
 * CORS headers for an MCP response. We echo the request `Origin` only when it is
 * allow-listed; disallowed or absent origins get no `Access-Control-Allow-Origin`
 * (browsers then block cross-origin reads). `Vary: Origin` keeps caches correct.
 */
function mcpCorsHeaders(originHeader: string | null, serverOrigin: string): Record<string, string> {
	const headers: Record<string, string> = { Vary: 'Origin' };
	if (originHeader && isAllowedMcpOrigin(originHeader, serverOrigin)) {
		headers['Access-Control-Allow-Origin'] = originHeader;
		headers['Access-Control-Expose-Headers'] = MCP_CORS_EXPOSE_HEADERS;
	}
	return headers;
}

function mcpAuthChallengeHeaders(
	url: URL,
	cors: Record<string, string>,
	authError?: OAuthConnectorError
): Record<string, string> {
	const { metadataUrl, scopes } = mcpOAuthDiscovery(url);
	return {
		'WWW-Authenticate': authError?.recognizedCredential
			? `Bearer error="invalid_token", resource_metadata="${metadataUrl}"`
			: `Bearer resource_metadata="${metadataUrl}", scope="${scopes.join(' ')}"`,
		'Cache-Control': 'no-store',
		...cors
	};
}

function mcpInsufficientScopeChallengeHeaders(
	url: URL,
	cors: Record<string, string>
): Record<string, string> {
	const { metadataUrl, scopes } = mcpOAuthDiscovery(url);
	const required = scopes.filter((scope) => scope !== 'offline_access').join(' ');
	return {
		'WWW-Authenticate': `Bearer error="insufficient_scope", scope="${required}", resource_metadata="${metadataUrl}"`,
		'Cache-Control': 'no-store',
		...cors
	};
}

function jsonRpcResult(id: JsonRpcId, result: unknown): JsonRpcResponse {
	return {
		jsonrpc: '2.0',
		id,
		result
	};
}

function jsonRpcError(
	id: JsonRpcId,
	code: number,
	message: string,
	data?: unknown
): JsonRpcResponse {
	return {
		jsonrpc: '2.0',
		id,
		error: {
			code,
			message,
			...(data === undefined ? {} : { data })
		}
	};
}

function isJsonContentType(contentType: string | null): boolean {
	if (!contentType) return false;
	return contentType.toLowerCase().split(';')[0]?.trim() === 'application/json';
}

/**
 * Streamable HTTP clients must send `Accept: application/json, text/event-stream`.
 * We tolerate a missing header (many simple HTTP clients omit it) but reject an
 * Accept that explicitly excludes both JSON and SSE.
 */
function acceptsMcpResponse(accept: string | null): boolean {
	if (!accept) return true;
	const normalized = accept.toLowerCase();
	return (
		normalized.includes('application/json') ||
		normalized.includes('text/event-stream') ||
		normalized.includes('*/*')
	);
}

function isSupportedProtocolVersion(version: string | null): boolean {
	if (!version) return true;
	return SUPPORTED_MCP_PROTOCOL_VERSIONS.has(version.trim());
}

function logMcpTransportRejection(params: {
	request: Request;
	eventType: string;
	reason: string;
	severity: 'low' | 'medium';
	metadata?: Record<string, unknown>;
	securityEventOptions?: SecurityEventLogOptions;
}): void {
	const context = getSecurityRequestContext(params.request);
	logSecurityEventAsync(
		{
			eventType: params.eventType,
			category: 'agent',
			outcome: 'blocked',
			severity: params.severity,
			actorType: 'anonymous',
			reason: params.reason,
			requestId: context.requestId,
			ipAddress: context.ipAddress,
			userAgent: context.userAgent,
			metadata: params.metadata ?? null
		},
		params.securityEventOptions ?? {}
	);
}

/** Gateway-owned tools (e.g. the table tools) that the chat catalog may not mount. */
function customOpForToolName(toolName: string): { op: string; tool_name: string } | null {
	return (
		Object.values(EXTERNAL_CUSTOM_OPS).find((entry) => entry?.tool_name === toolName) ?? null
	);
}

function inferToolOp(toolName: string): string {
	const registryEntry = getToolRegistry().byToolName[toolName];
	return (
		registryEntry?.op ?? customOpForToolName(toolName)?.op ?? normalizeGatewayOpName(toolName)
	);
}

/**
 * Edit-request tools that can only refuse while the deployment has edit requests
 * switched off. get_buildos_permissions stays: it still answers (scope + Workspace).
 */
const EDIT_REQUEST_TOOL_NAMES = new Set([
	'request_buildos_permission',
	'get_buildos_permission_request',
	'authorize_buildos_writes'
]);

/** Titles a person sees in a client's approval prompt: no internal "onto" jargon. */
const TOOL_TITLE_OVERRIDES: Record<string, string> = {
	search_ontology: 'Search all records'
};

function titleFromToolName(toolName: string): string {
	const override = TOOL_TITLE_OVERRIDES[toolName];
	if (override) return override;
	return toolName
		.split(/[_\-.]+/)
		.filter((part) => part && part !== 'onto')
		.map((part) =>
			part === 'buildos' ? 'BuildOS' : part.charAt(0).toUpperCase() + part.slice(1)
		)
		.join(' ');
}

/** An update that can archive (archived: true) hides the record: say so to clients. */
function canArchive(tool: { inputSchema?: unknown }): boolean {
	const properties = isRecord(tool.inputSchema) ? tool.inputSchema.properties : null;
	return isRecord(properties) && isRecord(properties.archived);
}

function isDestructiveOp(op: string): boolean {
	return (
		op.includes('.delete') ||
		op.includes('.unlink') ||
		op.includes('.archive') ||
		op.includes('.move')
	);
}

function toMcpTool(tool: ReturnType<typeof getPublicBuildosAgentTools>[number]) {
	const op = inferToolOp(tool.name);
	const requiredScopeMode = requiredScopeModeForOp(op);
	// Asking for something (an edit, or access to someone's projects) needs only read scope,
	// but it isn't read-only: it creates a request someone else sees.
	const asks =
		tool.name === 'request_buildos_permission' ||
		tool.name === 'request_buildos_access' ||
		tool.name === 'request_project_access' ||
		// Tasker 168: ask a project member to share more of one knowledge entry.
		tool.name === 'request_knowledge_access' ||
		// Posts a status line people see on the project; read scope, but not read-only.
		tool.name === 'report_agent_status';
	const write = asks || requiredScopeMode === 'read_write' || isWriteOp(op);
	const title =
		op === 'onto.table.create' ? 'Create or import a table' : titleFromToolName(tool.name);

	return {
		name: tool.name,
		title,
		description: tool.description,
		inputSchema: tool.inputSchema,
		securitySchemes: [
			{
				type: 'oauth2',
				scopes: ['buildos.read', ...(write && !asks ? ['buildos.write'] : [])]
			}
		],
		// Every tool returns a JSON object as structuredContent (success or error
		// envelope), so we declare a permissive object output schema. Per
		// MCP 2025-06-18, a tool returning structuredContent should advertise one.
		outputSchema: { type: 'object' },
		annotations: {
			title,
			readOnlyHint: !write,
			destructiveHint: write ? isDestructiveOp(op) || canArchive(tool) : false,
			idempotentHint: !write,
			openWorldHint: false
		}
	};
}

function readToolName(params: unknown): string {
	if (!isRecord(params) || typeof params.name !== 'string' || !params.name.trim()) {
		throw new ProtocolError(-32602, 'tools/call params.name is required');
	}
	return params.name.trim();
}

function readToolArguments(params: unknown): Record<string, unknown> | undefined {
	if (!isRecord(params) || params.arguments === undefined) {
		return undefined;
	}
	if (!isRecord(params.arguments)) {
		throw new ProtocolError(-32602, 'tools/call params.arguments must be an object');
	}
	return params.arguments;
}

function scopeFromCallerPolicy(caller: ExternalAgentCallerRecord): AgentCallScope {
	const scopeMode = extractScopeModeFromPolicy(caller.policy);
	const allowedProjectIds = caller.policy?.allowed_project_ids;
	return {
		mode: scopeMode,
		allowed_ops: extractAllowedOpsFromPolicy(caller.policy, scopeMode),
		...(Array.isArray(allowedProjectIds)
			? {
					project_ids: allowedProjectIds.filter(
						(id: unknown): id is string => typeof id === 'string'
					)
				}
			: {})
	};
}

/**
 * Authenticate a remote MCP request, accepting either:
 *  - an OAuth access token (browser / cloud connectors that completed the OAuth
 *    consent flow), or
 *  - a static BuildOS agent key (`boca_...`) pasted into MCP config headers by
 *    local clients such as Claude Code, Codex, or any custom HTTP client.
 *
 * OAuth is tried first. If the token is not a known OAuth token (401), we fall
 * back to the static-key path. Either way the returned scope is enforced
 * identically downstream. An OAuth denial (403, e.g. revoked grant) is NOT
 * downgraded to the static path.
 */
type BuildosMcpAuthentication = {
	credential: AgentCredentialReference;
	caller: ExternalAgentCallerRecord;
	scope: AgentCallScope;
	oauthGrantId?: string;
	projectScopeMode: BuildosAgentProjectScopeMode;
};

async function authenticateBuildosMcpRequest(params: {
	admin: any;
	request: Request;
	url: URL;
	securityEventOptions?: SecurityEventLogOptions;
}): Promise<BuildosMcpAuthentication> {
	try {
		const oauth = await authenticateOAuthMcpRequest({
			admin: params.admin,
			request: params.request,
			resource: mcpOAuthDiscovery(params.url).resource,
			securityEventOptions: params.securityEventOptions
		});
		return {
			caller: oauth.caller,
			credential: {
				kind: 'oauth',
				caller_id: oauth.caller.id,
				grant_id: oauth.grant.id,
				access_token_id: oauth.accessToken.id
			},
			oauthGrantId: oauth.grant.id,
			projectScopeMode: oauth.grant.project_scope_mode,
			scope: await resolveEffectiveAgentProjectScope({
				admin: params.admin,
				userId: oauth.caller.user_id,
				callerId: oauth.caller.id,
				oauthGrantId: oauth.grant.id,
				projectScopeMode: oauth.grant.project_scope_mode,
				scope: oauth.scope
			})
		};
	} catch (oauthError) {
		// A recognized OAuth credential cannot become a static key after revocation.
		if (
			!(oauthError instanceof OAuthConnectorError) ||
			oauthError.status !== 401 ||
			oauthError.recognizedCredential
		) {
			throw oauthError;
		}

		try {
			const caller = await authenticateExternalAgentCaller(
				params.admin,
				params.request,
				params.securityEventOptions
			);
			const legacyScope = scopeFromCallerPolicy(caller);
			const projectScopeMode = normalizeProjectScopeMode(
				caller.project_scope_mode,
				extractProjectScopeModeFromPolicy(caller.policy)
			);
			return {
				caller,
				credential: { kind: 'key', caller_id: caller.id, token_hash: caller.token_hash },
				projectScopeMode,
				scope: await resolveEffectiveAgentProjectScope({
					admin: params.admin,
					userId: caller.user_id,
					callerId: caller.id,
					projectScopeMode,
					scope: legacyScope
				})
			};
		} catch (callerError) {
			// The static key also failed to authenticate. Surface the original OAuth
			// 401 so MCP clients still receive the WWW-Authenticate challenge and can
			// discover the OAuth flow.
			if (
				callerError instanceof AgentCallAuthError &&
				(callerError.status === 401 || callerError.status === 403)
			) {
				throw oauthError;
			}
			throw callerError;
		}
	}
}

// ---------------------------------------------------------------------------
// Phase 2: tool profiles + ChatGPT-style search/fetch compatibility surface.
// All of this lives in the connector layer: the bearer agent-call gateway is
// untouched, and search/fetch are thin read-only wrappers over existing tools.
// ---------------------------------------------------------------------------

type McpToolProfile = 'general' | 'chatgpt_data_app' | 'local_admin';

const DISCOVERY_TOOL_NAMES = new Set(['skill_load', 'tool_search', 'tool_schema']);

/**
 * The active tool profile, selected via `?profile=` on the connector URL — a
 * lightweight stand-in until OAuth-consent profile selection lands (spec Phase 4).
 * Unknown/absent → `general`.
 *  - general:          curated read/write tools per grant; no registry-discovery tools.
 *  - chatgpt_data_app: ONLY read-only `search`/`fetch`, even if the grant allows writes.
 *  - local_admin:      full grant surface including discovery tools (local/dev clients).
 */
function parseMcpProfile(url: URL): McpToolProfile {
	const raw = url.searchParams.get('profile');
	if (raw === 'chatgpt_data_app' || raw === 'local_admin') {
		return raw;
	}
	return 'general';
}

function mcpServerInstructions(url: URL): string {
	if (parseMcpProfile(url) === 'chatgpt_data_app') {
		return 'Search records in connected BuildOS projects with search. Pass the full returned id to fetch. For a project link, fetch project:<UUID> using the ID from /projects/<UUID>. Cite the returned title and URL. This connection is read-only. Edits require an action-capable BuildOS connection.';
	}
	return [
		'Use the tools offered by this connection. You see only the projects the user approved for it; a project being public does not make it visible here.',
		'For a project briefing, call get_onto_project_status with project_id or a project name in query when available. To find something when you do not know its kind, use search_ontology; use the list_ and search_ tools for one kind with filters, and page with offset when pagination.has_more is true.',
		"Save a loose note, document or task in the user's Workspace using workspace.project_id from get_buildos_permissions. Tell the user where it went. If Workspace is unavailable, follow its grant link when supplied or ask for a writable destination. Never create a project just to hold one item.",
		'On a refusal, show error.details.access_needed.say_to_user. Offer next.open_url when supplied. If next.tool is request_project_access, get the user’s yes before contacting the owner, then check_project_access when resuming.',
		'While you work on a project outside BuildOS (code, files, the web), call report_agent_status with a one-line status when you start or switch tasks, and with done: true when you finish, so the user can see your work from BuildOS.'
	].join(' ');
}

const MCP_SEARCH_FETCH_TOOLS = [
	{
		name: 'search',
		title: 'Search',
		description:
			'Search tasks, plans, goals, documents, milestones, and risks in connected BuildOS projects. Pass a matching record id to fetch.',
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			required: ['query'],
			properties: {
				query: { type: 'string', description: 'Free-text search query.' }
			}
		},
		outputSchema: {
			type: 'object',
			properties: {
				results: {
					type: 'array',
					items: {
						type: 'object',
						properties: {
							id: { type: 'string' },
							title: { type: 'string' },
							url: { type: 'string' },
							text: { type: 'string' }
						}
					}
				}
			}
		},
		annotations: {
			title: 'Search',
			readOnlyHint: true,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: false
		}
	},
	{
		name: 'fetch',
		title: 'Fetch',
		description:
			'Read a BuildOS record by its typed ID. Use the ID from search, or project:<UUID> from a BuildOS project link.',
		inputSchema: {
			type: 'object',
			additionalProperties: false,
			required: ['id'],
			properties: {
				id: {
					type: 'string',
					description:
						'A record ID formatted as "<type>:<uuid>". For a project link, use "project:<uuid>".'
				}
			}
		},
		outputSchema: {
			type: 'object',
			properties: {
				id: { type: 'string' },
				title: { type: 'string' },
				text: { type: 'string' },
				url: { type: 'string' },
				metadata: { type: 'object' }
			}
		},
		annotations: {
			title: 'Fetch',
			readOnlyHint: true,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: false
		}
	}
];

const MCP_FETCH_CONFIG: Record<
	string,
	{ op: string; idArg: string; resultKey: string; extraArgs?: Record<string, unknown> }
> = {
	project: { op: 'onto.project.get', idArg: 'project_id', resultKey: 'project' },
	task: { op: 'onto.task.get', idArg: 'task_id', resultKey: 'task' },
	document: { op: 'onto.document.get', idArg: 'document_id', resultKey: 'document' },
	goal: { op: 'onto.goal.get', idArg: 'goal_id', resultKey: 'goal' },
	plan: { op: 'onto.plan.get', idArg: 'plan_id', resultKey: 'plan' },
	milestone: { op: 'onto.milestone.get', idArg: 'milestone_id', resultKey: 'milestone' },
	risk: { op: 'onto.risk.get', idArg: 'risk_id', resultKey: 'risk' },
	// A table fetch returns the whole table as CSV text (table.content).
	table: {
		op: 'onto.table.get',
		idArg: 'table_id',
		resultKey: 'table',
		extraArgs: { format: 'csv', row_limit: 0 }
	}
};

/**
 * A read-only projection of a grant. search/fetch must never escalate to writes,
 * so we drop write ops while preserving the grant's project scoping and any
 * explicit op restrictions.
 */
function readOnlyScopeFrom(scope: AgentCallScope): AgentCallScope {
	const readOps = Array.isArray(scope.allowed_ops)
		? scope.allowed_ops.filter((op) => !isWriteOp(op))
		: undefined;
	return {
		mode: 'read_only',
		...(readOps ? { allowed_ops: readOps } : {}),
		...(Array.isArray(scope.project_ids) ? { project_ids: scope.project_ids } : {})
	};
}

function resolveGatewayToolName(op: string): string | undefined {
	return (
		getToolRegistry().ops[op]?.tool_name ??
		(EXTERNAL_CUSTOM_OPS as Record<string, { tool_name: string } | undefined>)[op]?.tool_name
	);
}

/**
 * A document update's change receipt carries an inverse patch for the BuildOS
 * chat's Undo button. External agents cannot use it and it can be tens of KB,
 * so they get the +/- stats and hunks only.
 */
function withoutDocumentRevertPatch(result: Record<string, unknown>): Record<string, unknown> {
	const payload = result.result;
	if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return result;
	const change = (payload as Record<string, unknown>).document_change;
	if (!change || typeof change !== 'object' || !('revert_patch' in change)) return result;
	const { revert_patch: _revertPatch, ...externalChange } = change as Record<string, unknown>;
	return { ...result, result: { ...payload, document_change: externalChange } };
}

function wrapMcpToolResult(rawResult: Record<string, unknown>) {
	const result = withoutDocumentRevertPatch(rawResult);
	const isError = result.ok === false || Boolean(result.error);
	return {
		content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
		structuredContent: result,
		...(isError ? { isError: true } : {})
	};
}

async function runMcpSearch(params: {
	admin: any;
	caller: ExternalAgentCallerRecord;
	scope: AgentCallScope;
	origin: string;
	query: string;
	securityEventOptions?: SecurityEventLogOptions;
}): Promise<Record<string, unknown>> {
	const searchToolName = resolveGatewayToolName('onto.search');
	if (!searchToolName) {
		return { ok: false, error: { code: 'INTERNAL', message: 'search is unavailable' } };
	}
	const readScope = readOnlyScopeFrom(params.scope);
	const callSessionId = await createMcpCallSession({
		admin: params.admin,
		caller: params.caller,
		scope: readScope
	});
	const result = await executeBuildosAgentGatewayTool({
		admin: params.admin,
		userId: params.caller.user_id,
		callerId: params.caller.id,
		callSessionId,
		scope: readScope,
		toolName: searchToolName,
		arguments: { query: params.query, limit: 20 },
		securityEventOptions: params.securityEventOptions,
		connectorOrigin: params.origin
	});
	if (result.ok === false || result.error) {
		return result;
	}
	const payload = result.result;
	if (!isRecord(payload) || !Array.isArray(payload.results)) {
		return {
			ok: false,
			error: { code: 'INTERNAL', message: 'Missing BuildOS search results' }
		};
	}
	const results = payload.results
		.filter((row): row is Record<string, unknown> => isRecord(row))
		.map((row) => ({
			id: `${String(row.type)}:${String(row.id)}`,
			title: typeof row.title === 'string' && row.title ? row.title : '(untitled)',
			url: `${params.origin}/projects/${String(row.project_id ?? '')}`,
			text: typeof row.snippet === 'string' ? row.snippet : ''
		}));
	return { results };
}

async function runMcpFetch(params: {
	admin: any;
	caller: ExternalAgentCallerRecord;
	scope: AgentCallScope;
	origin: string;
	id: string;
	securityEventOptions?: SecurityEventLogOptions;
}): Promise<Record<string, unknown>> {
	const separator = params.id.indexOf(':');
	const type = separator === -1 ? '' : params.id.slice(0, separator);
	const entityId = separator === -1 ? '' : params.id.slice(separator + 1);
	const config = MCP_FETCH_CONFIG[type];
	if (!config || !entityId) {
		return {
			ok: false,
			error: {
				code: 'VALIDATION_ERROR',
				message: `Unsupported fetch id "${params.id}". Expected "<type>:<uuid>".`
			}
		};
	}
	const toolName = resolveGatewayToolName(config.op);
	if (!toolName) {
		return { ok: false, error: { code: 'INTERNAL', message: 'fetch is unavailable' } };
	}
	const readScope = readOnlyScopeFrom(params.scope);
	const callSessionId = await createMcpCallSession({
		admin: params.admin,
		caller: params.caller,
		scope: readScope
	});
	const result = await executeBuildosAgentGatewayTool({
		admin: params.admin,
		userId: params.caller.user_id,
		callerId: params.caller.id,
		callSessionId,
		scope: readScope,
		toolName,
		arguments: { [config.idArg]: entityId, ...(config.extraArgs ?? {}) },
		securityEventOptions: params.securityEventOptions,
		connectorOrigin: params.origin
	});
	if (result.ok === false || result.error) {
		return result;
	}
	const payload = isRecord(result.result) ? result.result : {};
	const entity = payload[config.resultKey];
	if (!isRecord(entity)) {
		return { ok: false, error: { code: 'INTERNAL', message: 'Missing BuildOS record' } };
	}
	const title =
		(typeof entity.title === 'string' && entity.title) ||
		(typeof entity.name === 'string' && entity.name) ||
		'(untitled)';
	let text =
		typeof entity.content === 'string'
			? entity.content
			: typeof entity.description === 'string'
				? entity.description
				: '';
	// For a project fetch, lead with the START HERE orientation document so the
	// agent gets the "lay of the land" instead of just the one-line description.
	const startHere = isRecord(payload.start_here) ? payload.start_here : null;
	if (type === 'project' && startHere && typeof startHere.content === 'string') {
		text = text ? `${startHere.content}\n\n---\n\n${text}` : startHere.content;
	}
	const entityPath =
		type === 'table' && typeof entity.url === 'string' && entity.url.startsWith('/')
			? entity.url
			: `/projects/${String(entity.project_id ?? entityId)}`;
	return {
		id: params.id,
		title,
		text,
		url: `${params.origin}${entityPath}`,
		metadata: {
			type,
			project_id: entity.project_id ?? null,
			type_key: entity.type_key ?? null,
			state_key: entity.state_key ?? null,
			...(type === 'table' &&
				typeof entity.imported_at === 'string' && { imported_at: entity.imported_at }),
			...(type === 'table' &&
				typeof entity.source_url === 'string' && { source_url: entity.source_url }),
			...(entity.content_truncated === true ? { content_truncated: true } : {}),
			updated_at: entity.updated_at ?? null
		}
	};
}

// ---------------------------------------------------------------------------
// Cursor pagination for list methods (tools/list, resources/list).
// Opaque cursor = base64url-encoded integer offset. Invalid cursor → -32602.
// ---------------------------------------------------------------------------

const MCP_LIST_PAGE_SIZE = 100;

function decodeMcpCursor(rawParams: unknown): number {
	if (!isRecord(rawParams) || rawParams.cursor === undefined || rawParams.cursor === null) {
		return 0;
	}
	if (typeof rawParams.cursor !== 'string') {
		throw new ProtocolError(-32602, 'cursor must be a string');
	}
	let decoded: string;
	try {
		decoded = Buffer.from(rawParams.cursor, 'base64url').toString('utf8');
	} catch {
		throw new ProtocolError(-32602, 'Invalid pagination cursor');
	}
	const offset = Number.parseInt(decoded, 10);
	if (!Number.isInteger(offset) || offset < 0 || String(offset) !== decoded) {
		throw new ProtocolError(-32602, 'Invalid pagination cursor');
	}
	return offset;
}

function encodeMcpCursor(offset: number): string {
	return Buffer.from(String(offset), 'utf8').toString('base64url');
}

function paginateMcpList<T>(
	items: T[],
	rawParams: unknown,
	key: 'tools' | 'resources'
): Record<string, unknown> {
	const offset = decodeMcpCursor(rawParams);
	const page = items.slice(offset, offset + MCP_LIST_PAGE_SIZE);
	const nextOffset = offset + MCP_LIST_PAGE_SIZE;
	return {
		[key]: page,
		...(nextOffset < items.length ? { nextCursor: encodeMcpCursor(nextOffset) } : {})
	};
}

// ---------------------------------------------------------------------------
// Phase 5: MCP resources. Read-only, scope-enforced. Each in-scope project is
// exposed as a START HERE orientation resource; resources/read also accepts any
// project or document URI and reuses the read-only fetch path.
// ---------------------------------------------------------------------------

const MCP_RESOURCE_SCHEME = 'buildos';
const MCP_RESOURCE_FETCHABLE_TYPES = new Set(['project', 'document', 'table']);

function resourceUriFor(type: string, id: string): string {
	return `${MCP_RESOURCE_SCHEME}://${type}/${id}`;
}

function parseResourceUri(uri: string): { type: string; id: string } | null {
	let parsed: URL;
	try {
		parsed = new URL(uri);
	} catch {
		return null;
	}
	if (parsed.protocol !== `${MCP_RESOURCE_SCHEME}:`) return null;
	// buildos://<type>/<id> → hostname = type, pathname = /<id>
	const type = parsed.hostname;
	const id = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
	if (!MCP_RESOURCE_FETCHABLE_TYPES.has(type) || !id) return null;
	return { type, id };
}

async function listMcpResourcesForCaller(params: {
	admin: any;
	caller: ExternalAgentCallerRecord;
	scope: AgentCallScope;
}): Promise<Array<Record<string, unknown>>> {
	const allowedProjectIds = new Set(params.scope.project_ids ?? []);
	if (!allowedProjectIds.size) return [];
	const projects = await loadVisibleProjectsForOAuth(params.admin, params.caller.user_id);
	return projects
		.filter((project) => allowedProjectIds.has(project.id))
		.map((project) => ({
			uri: resourceUriFor('project', project.id),
			name: `${project.name} — project context`,
			description:
				typeof project.description === 'string' && project.description
					? project.description
					: 'BuildOS project START HERE orientation.',
			mimeType: 'text/markdown'
		}))
		.sort((left, right) => String(left.uri).localeCompare(String(right.uri)));
}

async function dispatchAuthenticatedMcpMethod(params: {
	admin: any;
	request: Request;
	url: URL;
	method: string;
	rawParams: unknown;
	auth: BuildosMcpAuthentication;
	securityEventOptions?: SecurityEventLogOptions;
}) {
	const auth = params.auth;

	switch (params.method) {
		case 'initialize': {
			// Echo the client's requested protocol version when we support it
			// (MCP spec: a server MUST respond with the same version if supported,
			// otherwise its own latest). Fall back to our latest when the request
			// omits a version or asks for one we don't speak.
			const requestedVersion =
				isRecord(params.rawParams) && typeof params.rawParams.protocolVersion === 'string'
					? params.rawParams.protocolVersion.trim()
					: null;
			const negotiatedVersion =
				requestedVersion && SUPPORTED_MCP_PROTOCOL_VERSIONS.has(requestedVersion)
					? requestedVersion
					: MCP_PROTOCOL_VERSION;
			return {
				protocolVersion: negotiatedVersion,
				capabilities: {
					tools: { listChanged: false },
					resources: { listChanged: false }
				},
				serverInfo: MCP_SERVER_INFO,
				instructions: mcpServerInstructions(params.url)
			};
		}

		case 'ping':
			// MCP utility: a ping response is an empty result.
			return {};

		case 'tools/list': {
			const profile = parseMcpProfile(params.url);
			let tools: ReturnType<typeof toMcpTool>[] | typeof MCP_SEARCH_FETCH_TOOLS;
			if (profile === 'chatgpt_data_app') {
				tools = MCP_SEARCH_FETCH_TOOLS;
			} else {
				let scoped = getPublicBuildosAgentTools(auth.scope);
				try {
					const grants = await new PermissionRequestService(
						params.admin,
						auth.credential,
						auth.scope
					).grants();
					const extras = scopedPermissionTools(grants);
					scoped.push(...extras.filter((t) => !scoped.some((s) => s.name === t.name)));
				} catch (error) {
					// Disabled feature leaves legacy discovery intact, minus the edit-request
					// tools that would only ever answer FEATURE_DISABLED.
					if (error instanceof PermissionRequestError && error.code === 'FEATURE_DISABLED') {
						scoped = scoped.filter((tool) => !EDIT_REQUEST_TOOL_NAMES.has(tool.name));
					}
				}
				if (profile === 'general') {
					scoped = scoped.filter((tool) => !DISCOVERY_TOOL_NAMES.has(tool.name));
				}
				tools = scoped.map(toMcpTool);
			}
			return paginateMcpList([...tools], params.rawParams, 'tools');
		}

		case 'resources/list': {
			const resources = await listMcpResourcesForCaller({
				admin: params.admin,
				caller: auth.caller,
				scope: auth.scope
			});
			return paginateMcpList(resources, params.rawParams, 'resources');
		}

		case 'resources/templates/list':
			// No URI templates in v1, but answer the method so clients don't error.
			return { resourceTemplates: [] };

		case 'resources/read': {
			const uri =
				isRecord(params.rawParams) && typeof params.rawParams.uri === 'string'
					? params.rawParams.uri.trim()
					: '';
			const parsedResource = parseResourceUri(uri);
			if (!parsedResource) {
				throw new ProtocolError(
					-32602,
					`Unsupported resource uri "${uri}". Expected "buildos://project/<id>", "buildos://document/<id>", or "buildos://table/<id>".`
				);
			}
			const result = await runMcpFetch({
				admin: params.admin,
				caller: auth.caller,
				scope: auth.scope,
				origin: params.url.origin,
				id: `${parsedResource.type}:${parsedResource.id}`,
				securityEventOptions: params.securityEventOptions
			});
			if (result.ok === false || result.error) {
				const message =
					isRecord(result.error) && typeof result.error.message === 'string'
						? result.error.message
						: 'Resource not found or outside the granted scope';
				throw new OAuthConnectorError(message, 404, 'not_found');
			}
			return {
				contents: [
					{
						uri,
						mimeType: parsedResource.type === 'table' ? 'text/csv' : 'text/markdown',
						text: typeof result.text === 'string' ? result.text : ''
					}
				]
			};
		}

		case 'tools/call': {
			const profile = parseMcpProfile(params.url);
			const toolName = readToolName(params.rawParams);
			const toolArgs = readToolArguments(params.rawParams);
			const origin = params.url.origin;

			// The data profile is a hard read-only surface: only search/fetch are
			// callable, even if the underlying grant has write access.
			if (profile === 'chatgpt_data_app') {
				if (toolName === 'search') {
					return wrapMcpToolResult(
						await runMcpSearch({
							admin: params.admin,
							caller: auth.caller,
							scope: auth.scope,
							origin,
							query: typeof toolArgs?.query === 'string' ? toolArgs.query : '',
							securityEventOptions: params.securityEventOptions
						})
					);
				}
				if (toolName === 'fetch') {
					return wrapMcpToolResult(
						await runMcpFetch({
							admin: params.admin,
							caller: auth.caller,
							scope: auth.scope,
							origin,
							id: typeof toolArgs?.id === 'string' ? toolArgs.id : '',
							securityEventOptions: params.securityEventOptions
						})
					);
				}
				return wrapMcpToolResult({
					ok: false,
					error: {
						code: 'FORBIDDEN',
						message: `Tool "${toolName}" is not available in the data profile. Use search or fetch.`
					}
				});
			}

			// The general profile hides discovery tools from tools/list; enforce the
			// same boundary at call time so the filter is a surface, not a veneer.
			if (profile === 'general' && DISCOVERY_TOOL_NAMES.has(toolName)) {
				return wrapMcpToolResult({
					ok: false,
					error: {
						code: 'FORBIDDEN',
						message: `Tool "${toolName}" is not available in this profile.`
					}
				});
			}

			const callSessionId = await createMcpCallSession({
				admin: params.admin,
				caller: auth.caller,
				scope: auth.scope
			});
			const result = await executeBuildosAgentGatewayTool({
				credential: auth.credential,
				admin: params.admin,
				userId: auth.caller.user_id,
				callerId: auth.caller.id,
				oauthGrantId: auth.oauthGrantId,
				projectScopeMode: auth.projectScopeMode,
				callSessionId,
				scope: auth.scope,
				toolName,
				arguments: toolArgs,
				securityEventOptions: params.securityEventOptions,
				connectorOrigin: params.url.origin
			});
			if (isRecord(result.error) && result.error.code === 'INSUFFICIENT_SCOPE') {
				if (params.url.searchParams.get('auth_errors') === 'tool') {
					return {
						...wrapMcpToolResult(result),
						_meta: {
							'mcp/www_authenticate': `Bearer resource_metadata="${protectedResourceMetadataUrl(origin)}", error="insufficient_scope", scope="buildos.read buildos.write"`
						}
					};
				}
				throw new OAuthConnectorError(
					'Approved writes require reconnecting with buildos.write. Refresh tools after reconnecting.',
					403,
					'insufficient_scope'
				);
			}
			return wrapMcpToolResult(result);
		}

		default:
			throw new OAuthConnectorError(
				`Method not found: ${params.method}`,
				400,
				'method_not_found'
			);
	}
}

async function dispatchMcpMethod(params: {
	admin: any;
	request: Request;
	url: URL;
	method: string;
	rawParams: unknown;
	securityEventOptions?: SecurityEventLogOptions;
}) {
	const auth = await authenticateBuildosMcpRequest({
		admin: params.admin,
		request: params.request,
		url: params.url,
		securityEventOptions: params.securityEventOptions
	});

	return dispatchAuthenticatedMcpMethod({ ...params, auth });
}

async function dispatchModernMcpMethod(params: {
	admin: any;
	request: Request;
	url: URL;
	method: string;
	rawParams: unknown;
	auth: BuildosMcpAuthentication;
	securityEventOptions?: SecurityEventLogOptions;
}): Promise<unknown> {
	try {
		return await dispatchAuthenticatedMcpMethod(params);
	} catch (error) {
		if (error instanceof ProtocolError) throw error;

		if (error instanceof OAuthConnectorError && error.code === 'not_found') {
			const uri =
				isRecord(params.rawParams) && typeof params.rawParams.uri === 'string'
					? params.rawParams.uri
					: '';
			throw new ResourceNotFoundError(uri, error.description);
		}

		if (error instanceof OAuthConnectorError && error.code === 'method_not_found') {
			throw new ProtocolError(-32601, error.description);
		}

		if (error instanceof OAuthConnectorError && error.code === 'insufficient_scope') {
			return {
				...wrapMcpToolResult({
					ok: false,
					error: { code: 'INSUFFICIENT_SCOPE', message: error.description }
				}),
				_meta: {
					'mcp/www_authenticate': `Bearer resource_metadata="${protectedResourceMetadataUrl(params.url.origin)}", error="insufficient_scope", scope="buildos.read buildos.write"`
				}
			};
		}
		if (error instanceof OAuthConnectorError) {
			throw new ProtocolError(-32003, error.description);
		}

		throw new ProtocolError(-32603, 'BuildOS MCP request failed');
	}
}

/** Key of the consent page in a tools/call input request (and its retry's response). */
const ACCESS_CONSENT_INPUT_KEY = 'buildos_access';

/**
 * A refusal the person can clear in one tap (tasker 140, "you" walls) becomes an
 * inline consent page for clients that declared URL elicitation on this request
 * (protocol 2026-07-28): the client opens the page, then retries the same call, which
 * re-reads access and succeeds. One ask per call: if the retry still hits a wall (or
 * the person declined), the ordinary refusal with the link comes back.
 */
export function accessConsentInputRequired(
	result: CallToolResult,
	mcpReq: { envelope?: Record<string, unknown>; inputResponses?: Record<string, unknown> }
): InputRequiredResult | null {
	if (mcpReq.inputResponses && ACCESS_CONSENT_INPUT_KEY in mcpReq.inputResponses) return null;
	const capabilities = mcpReq.envelope?.[CLIENT_CAPABILITIES_META_KEY];
	const elicitation =
		isRecord(capabilities) && isRecord(capabilities.elicitation)
			? capabilities.elicitation
			: null;
	if (!elicitation || !isRecord(elicitation.url)) return null;

	const structured = isRecord(result.structuredContent) ? result.structuredContent : null;
	const error = structured && isRecord(structured.error) ? structured.error : null;
	const details = error && isRecord(error.details) ? error.details : null;
	const accessNeeded = details && isRecord(details.access_needed) ? details.access_needed : null;
	const next = accessNeeded && isRecord(accessNeeded.next) ? accessNeeded.next : null;
	if (accessNeeded?.who_can_fix !== 'you' || typeof next?.open_url !== 'string') return null;

	return inputRequired({
		inputRequests: {
			[ACCESS_CONSENT_INPUT_KEY]: inputRequired.elicitUrl({
				message:
					typeof accessNeeded.say_to_user === 'string'
						? accessNeeded.say_to_user
						: 'Allow this in BuildOS, then the agent will try again.',
				url: next.open_url
			})
		}
	});
}

function createAuthenticatedModernMcpServer(params: {
	admin: any;
	request: Request;
	url: URL;
	auth: BuildosMcpAuthentication;
	securityEventOptions?: SecurityEventLogOptions;
}): Server {
	const server = new Server(MCP_SERVER_INFO, {
		supportedProtocolVersions: [MCP_MODERN_PROTOCOL_VERSION],
		capabilities: {
			tools: { listChanged: false },
			resources: { listChanged: false }
		},
		instructions: mcpServerInstructions(params.url),
		// Discovery and schemas are stable enough to remove repeat round trips. Tool
		// visibility is auth-scoped, so every cacheable result stays private; live
		// resource data remains uncached.
		cacheHints: {
			'server/discover': { ttlMs: 300_000, cacheScope: 'private' },
			'tools/list': { ttlMs: 60_000, cacheScope: 'private' },
			'resources/list': { ttlMs: 0, cacheScope: 'private' },
			'resources/templates/list': { ttlMs: 300_000, cacheScope: 'private' },
			'resources/read': { ttlMs: 0, cacheScope: 'private' }
		}
	});

	const dispatch = (method: string, rawParams: unknown) =>
		dispatchModernMcpMethod({
			...params,
			method,
			rawParams
		});

	server.setRequestHandler(
		'tools/list',
		async (request) => (await dispatch('tools/list', request.params)) as ListToolsResult
	);

	server.setRequestHandler('tools/call', async (request, ctx) => {
		const result = (await dispatch('tools/call', request.params)) as CallToolResult;
		const consent = accessConsentInputRequired(
			result,
			ctx.mcpReq as {
				envelope?: Record<string, unknown>;
				inputResponses?: Record<string, unknown>;
			}
		);
		if (consent) return consent;
		return server.projectCallToolResult(result, { type: 'object' });
	});

	server.setRequestHandler(
		'resources/list',
		async (request) => (await dispatch('resources/list', request.params)) as ListResourcesResult
	);

	server.setRequestHandler(
		'resources/templates/list',
		async (request) =>
			(await dispatch(
				'resources/templates/list',
				request.params
			)) as ListResourceTemplatesResult
	);

	server.setRequestHandler(
		'resources/read',
		async (request) => (await dispatch('resources/read', request.params)) as ReadResourceResult
	);

	return server;
}

async function jsonRpcIdFromRequest(request: Request): Promise<JsonRpcId> {
	try {
		const body = (await request.clone().json()) as unknown;
		if (!isRecord(body)) return null;
		const id = body.id;
		return typeof id === 'string' || typeof id === 'number' || id === null ? id : null;
	} catch {
		return null;
	}
}

async function handleBuildosModernMcpPost(params: {
	admin: any;
	request: Request;
	url: URL;
	cors: Record<string, string>;
	securityEventOptions?: SecurityEventLogOptions;
}): Promise<Response> {
	let auth: BuildosMcpAuthentication;
	try {
		auth = await authenticateBuildosMcpRequest(params);
	} catch (error) {
		const id = await jsonRpcIdFromRequest(params.request);
		if (error instanceof OAuthConnectorError && error.status === 401) {
			return new Response(JSON.stringify(jsonRpcError(id, -32001, error.description)), {
				status: 401,
				headers: {
					...mcpAuthChallengeHeaders(params.url, params.cors, error),
					'Content-Type': 'application/json'
				}
			});
		}

		if (
			error instanceof OAuthConnectorError &&
			error.status === 403 &&
			error.code === 'insufficient_scope'
		) {
			return new Response(JSON.stringify(jsonRpcError(id, -32003, error.description)), {
				status: 403,
				headers: {
					...mcpInsufficientScopeChallengeHeaders(params.url, params.cors),
					'Content-Type': 'application/json'
				}
			});
		}

		if (error instanceof OAuthConnectorError) {
			return json(jsonRpcError(id, -32003, error.description), {
				status: error.status,
				headers: { 'Cache-Control': 'no-store', ...params.cors }
			});
		}

		throw error;
	}

	const handler = createMcpHandler(
		() =>
			createAuthenticatedModernMcpServer({
				admin: params.admin,
				request: params.request,
				url: params.url,
				auth,
				securityEventOptions: params.securityEventOptions
			}),
		{ legacy: 'reject', responseMode: 'json' }
	);
	const response = await handler.fetch(params.request);
	let scopeChallenge = false;
	if (params.url.searchParams.get('auth_errors') !== 'tool') {
		try {
			const body = await response.clone().json();
			scopeChallenge = Boolean(body?.result?._meta?.['mcp/www_authenticate']);
		} catch {
			/* Non-JSON protocol responses retain SDK status. */
		}
	}
	const headers = new Headers(response.headers);
	headers.set('Cache-Control', 'no-store');
	if (scopeChallenge)
		headers.set(
			'WWW-Authenticate',
			mcpInsufficientScopeChallengeHeaders(params.url, {})['WWW-Authenticate']!
		);
	for (const [name, value] of Object.entries(params.cors)) {
		headers.set(name, value);
	}

	return new Response(response.body, {
		status: scopeChallenge ? 403 : response.status,
		statusText: scopeChallenge ? 'Forbidden' : response.statusText,
		headers
	});
}

function parseJsonRpcRequest(body: unknown): JsonRpcRequest {
	if (!isRecord(body) || typeof body.method !== 'string') {
		throw new OAuthConnectorError('MCP request must include a method', 400, 'invalid_request');
	}

	return body as JsonRpcRequest;
}

export async function handleBuildosMcpPost(params: {
	admin: any;
	request: Request;
	url: URL;
	securityEventOptions?: SecurityEventLogOptions;
}): Promise<Response> {
	const serverOrigin = params.url.origin;
	const originHeader = params.request.headers.get('origin');
	const cors = mcpCorsHeaders(originHeader, serverOrigin);

	const respond = (body: unknown, status = 200): Response =>
		json(body, { status, headers: { 'Cache-Control': 'no-store', ...cors } });

	// Transport guards run before auth and body parsing: cheap, and they keep a
	// DNS-rebinding attacker from reaching the auth/DB layer at all.
	if (!isAllowedMcpOrigin(originHeader, serverOrigin)) {
		logMcpTransportRejection({
			request: params.request,
			eventType: 'mcp_origin_rejected',
			reason: 'Disallowed browser Origin for MCP request',
			severity: 'medium',
			metadata: { origin: originHeader },
			securityEventOptions: params.securityEventOptions
		});
		return respond(jsonRpcError(null, -32600, 'Origin not allowed'), 403);
	}

	if (!isJsonContentType(params.request.headers.get('content-type'))) {
		logMcpTransportRejection({
			request: params.request,
			eventType: 'mcp_protocol_rejected',
			reason: 'Unsupported Content-Type for MCP POST',
			severity: 'low',
			securityEventOptions: params.securityEventOptions
		});
		return respond(jsonRpcError(null, -32600, 'Content-Type must be application/json'), 415);
	}

	if (!acceptsMcpResponse(params.request.headers.get('accept'))) {
		logMcpTransportRejection({
			request: params.request,
			eventType: 'mcp_protocol_rejected',
			reason: 'Accept header excludes application/json and text/event-stream',
			severity: 'low',
			securityEventOptions: params.securityEventOptions
		});
		return respond(jsonRpcError(null, -32600, 'Accept must include application/json'), 406);
	}

	let classificationBody: unknown;
	try {
		classificationBody = await params.request.clone().json();
	} catch {
		classificationBody = undefined;
	}
	const classificationParams = isRecord(classificationBody)
		? classificationBody.params
		: undefined;
	const classificationMeta = isRecord(classificationParams)
		? classificationParams._meta
		: undefined;
	const claimsModernProtocol =
		params.request.headers.get('mcp-protocol-version') === MCP_MODERN_PROTOCOL_VERSION ||
		(isRecord(classificationMeta) &&
			classificationMeta['io.modelcontextprotocol/protocolVersion'] ===
				MCP_MODERN_PROTOCOL_VERSION);
	const hasJsonRpcMethod =
		isRecord(classificationBody) && typeof classificationBody.method === 'string';

	// Keep the proven BuildOS auth/policy dispatcher shared, but let the official
	// v2 SDK own modern envelope/header validation and wire projection. The legacy
	// path stays byte-compatible during the client rollout.
	if (
		claimsModernProtocol ||
		(hasJsonRpcMethod && !(await isLegacyRequest(params.request, classificationBody)))
	) {
		return handleBuildosModernMcpPost({
			...params,
			cors
		});
	}

	const protocolVersion = params.request.headers.get('mcp-protocol-version');
	if (!isSupportedProtocolVersion(protocolVersion)) {
		logMcpTransportRejection({
			request: params.request,
			eventType: 'mcp_protocol_rejected',
			reason: 'Unsupported MCP-Protocol-Version',
			severity: 'low',
			metadata: { protocol_version: protocolVersion },
			securityEventOptions: params.securityEventOptions
		});
		return respond(
			jsonRpcError(null, -32600, `Unsupported MCP-Protocol-Version: ${protocolVersion}`),
			400
		);
	}

	let parsedBody: unknown;
	try {
		parsedBody = await params.request.json();
	} catch {
		return respond(jsonRpcError(null, -32700, 'Parse error'), 400);
	}

	if (Array.isArray(parsedBody)) {
		return respond(jsonRpcError(null, -32600, 'Batch requests are not supported'), 400);
	}

	let rpcRequest: JsonRpcRequest;
	try {
		rpcRequest = parseJsonRpcRequest(parsedBody);
	} catch (error) {
		return respond(
			jsonRpcError(
				null,
				-32600,
				error instanceof Error ? error.message : 'Invalid MCP request'
			),
			400
		);
	}

	const id = rpcRequest.id ?? null;
	// Streamable HTTP: any accepted client notification (no id) gets a 202 with
	// no body — not just notifications/initialized. Clients send e.g.
	// notifications/cancelled and notifications/progress; answering those with a
	// JSON-RPC error violates the transport spec.
	if (rpcRequest.id === undefined && rpcRequest.method?.startsWith('notifications/')) {
		return new Response(null, { status: 202, headers: cors });
	}

	try {
		const result = await dispatchMcpMethod({
			admin: params.admin,
			request: params.request,
			url: params.url,
			method: rpcRequest.method ?? '',
			rawParams: rpcRequest.params,
			securityEventOptions: params.securityEventOptions
		});
		return respond(jsonRpcResult(id, result));
	} catch (error) {
		if (error instanceof OAuthConnectorError && error.status === 401) {
			return new Response(JSON.stringify(jsonRpcError(id, -32001, error.description)), {
				status: 401,
				headers: {
					...mcpAuthChallengeHeaders(params.url, cors, error),
					'Content-Type': 'application/json'
				}
			});
		}

		if (
			error instanceof OAuthConnectorError &&
			error.status === 403 &&
			error.code === 'insufficient_scope'
		) {
			return new Response(JSON.stringify(jsonRpcError(id, -32003, error.description)), {
				status: 403,
				headers: {
					...mcpInsufficientScopeChallengeHeaders(params.url, cors),
					'Content-Type': 'application/json'
				}
			});
		}

		if (error instanceof OAuthConnectorError && error.code === 'method_not_found') {
			return respond(jsonRpcError(id, -32601, error.description), 400);
		}

		// Resource misses use Invalid Params plus the requested URI in `data`.
		// Accepting the older -32002 value remains a client-side compatibility job.
		if (error instanceof OAuthConnectorError && error.code === 'not_found') {
			const uri =
				isRecord(rpcRequest.params) && typeof rpcRequest.params.uri === 'string'
					? rpcRequest.params.uri
					: '';
			return respond(jsonRpcError(id, -32602, error.description, { uri }), error.status);
		}

		if (error instanceof OAuthConnectorError) {
			return respond(jsonRpcError(id, -32003, error.description), error.status);
		}

		if (error instanceof ProtocolError) {
			return respond(
				jsonRpcError(id, error.code, error.message, error.data),
				error.code === -32603 ? 500 : 400
			);
		}

		return respond(jsonRpcError(id, -32603, 'BuildOS MCP request failed'), 500);
	}
}

/**
 * GET on the MCP endpoint. Streamable HTTP allows GET only for server-to-client
 * SSE streaming, which v1 does not offer. So: unauthenticated GET returns the
 * OAuth challenge (with a discovery body); authenticated GET returns 405 because
 * there is no stream to open. v1 is stateless and emits no `Mcp-Session-Id`.
 */
export async function handleBuildosMcpGet(params: {
	admin: any;
	request: Request;
	url: URL;
	securityEventOptions?: SecurityEventLogOptions;
}): Promise<Response> {
	const serverOrigin = params.url.origin;
	const originHeader = params.request.headers.get('origin');
	const cors = mcpCorsHeaders(originHeader, serverOrigin);

	if (!isAllowedMcpOrigin(originHeader, serverOrigin)) {
		logMcpTransportRejection({
			request: params.request,
			eventType: 'mcp_origin_rejected',
			reason: 'Disallowed browser Origin for MCP GET',
			severity: 'medium',
			metadata: { origin: originHeader },
			securityEventOptions: params.securityEventOptions
		});
		return json(jsonRpcError(null, -32600, 'Origin not allowed'), {
			status: 403,
			headers: { 'Cache-Control': 'no-store', ...cors }
		});
	}

	const discovery = mcpOAuthDiscovery(params.url);
	const unauthenticatedChallenge = (authError?: OAuthConnectorError): Response =>
		new Response(
			JSON.stringify({
				name: BUILDOS_CONNECTOR_PUBLIC_NAME,
				server: BUILDOS_MCP_SERVER_NAME,
				resource: discovery.resource,
				authorization: discovery.metadataUrl
			}),
			{
				status: 401,
				headers: {
					...mcpAuthChallengeHeaders(params.url, cors, authError),
					'Content-Type': 'application/json'
				}
			}
		);

	try {
		await authenticateBuildosMcpRequest({
			admin: params.admin,
			request: params.request,
			url: params.url,
			securityEventOptions: params.securityEventOptions
		});
	} catch (error) {
		if (error instanceof OAuthConnectorError && error.status === 401) {
			return unauthenticatedChallenge(error);
		}
		if (
			error instanceof OAuthConnectorError &&
			error.status === 403 &&
			error.code === 'insufficient_scope'
		) {
			return new Response(JSON.stringify(jsonRpcError(null, -32003, error.description)), {
				status: 403,
				headers: {
					...mcpInsufficientScopeChallengeHeaders(params.url, cors),
					'Content-Type': 'application/json'
				}
			});
		}
		if (error instanceof OAuthConnectorError) {
			return json(jsonRpcError(null, -32003, error.description), {
				status: error.status,
				headers: { 'Cache-Control': 'no-store', ...cors }
			});
		}
		throw error;
	}

	// Authenticated, but no server-to-client stream is offered in v1.
	return new Response(null, {
		status: 405,
		headers: { 'Cache-Control': 'no-store', Allow: 'POST, OPTIONS', ...cors }
	});
}

export function handleBuildosMcpOptions(request: Request, url: URL): Response {
	const originHeader = request.headers.get('origin');
	return new Response(null, {
		status: 204,
		headers: {
			...mcpCorsHeaders(originHeader, url.origin),
			'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
			'Access-Control-Allow-Headers': MCP_CORS_ALLOW_HEADERS
		}
	});
}
