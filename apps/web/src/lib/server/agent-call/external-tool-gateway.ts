// apps/web/src/lib/server/agent-call/external-tool-gateway.ts
import type { AgentCredentialReference } from '@buildos/shared-types';
import {
	PERMISSION_CONTROL_TOOLS,
	PermissionRequestError,
	PermissionRequestService
} from './permission-requests.service';
import {
	removeTaskCalendarEvents,
	restoreTaskCalendarEvents
} from '$lib/server/ontology/task-calendar-removal';
import { executePeopleTool, PEOPLE_TOOL_NAMES, PEOPLE_TOOLS } from './people-tools.service';
import {
	AGENT_STATUS_TOOL_NAMES,
	AGENT_STATUS_TOOLS,
	executeAgentStatusTool
} from './agent-status-tools.service';
import { sendShareAskedEmail } from '$lib/server/knowledge/sharing.server';
// apps/web/src/lib/server/agent-call/external-tool-gateway.ts
//
// Web-side adapter + discovery surface for the BuildOS agent-call gateway.
//
// The op-execution core (handlers, dispatcher, registry building, write audit
// wiring) lives in @buildos/shared-agent-ops so a Node worker (no
// SvelteKit/$lib/$env) can execute BuildOS write+read ops. This file keeps the
// web-only concerns:
//   - tool discovery (tool_search / tool_schema / skill_load + direct tools)
//   - the concrete CalendarPort adapter (CalendarExecutor)
//   - the concrete TaskSyncPort adapter (TaskEventSyncService)
//   - wiring the web tool registry into the shared dispatcher
import type {
	AgentCallScope,
	BuildosAgentProjectScopeMode,
	BuildosAgentDiscoveryToolName,
	BuildosAgentToolDefinition,
	ToolJsonObjectSchema
} from '@buildos/shared-types';
import {
	buildExecError,
	buildExternalGatewayRegistry as buildExternalGatewayRegistryCore,
	buildExternalToolDescription,
	clampLimit,
	executeGatewayOp,
	summarizeDescription,
	EXTERNAL_CUSTOM_OPS,
	type ExternalGatewayRegistry,
	type ExternalGatewayRegistryEntry,
	type RegistryOp,
	type CalendarPort,
	type TaskSyncPort
} from '@buildos/shared-agent-ops/gateway/op-execution-gateway';
import { ensureActorId } from '$lib/services/ontology/ontology-projects.service';
import { buildAccessNeeded } from '@buildos/shared-agent-ops/gateway/access-wall';
import { buildConnectorGrantUrl, linkAccessNeeded } from './connector-grant-links';

export { buildConnectorGrantUrl, linkAccessNeeded };
import { TaskEventSyncService } from '$lib/services/ontology/task-event-sync.service';
import { GATEWAY_TOOL_DEFINITIONS, getToolRegistry } from '@buildos/agentic-chat-runtime/catalog';
import {
	buildToolSearchNoMatchesPayload,
	computeToolMatchScore,
	searchToolRegistry,
	toolSearchQueryHasWriteIntent,
	type ToolSearchOptions
} from '$lib/services/agentic-chat/tools/registry/tool-search';
import { normalizeGatewayOpName } from '$lib/services/agentic-chat/tools/registry/gateway-op-aliases';
import { loadSkill } from '$lib/services/agentic-chat/tools/skills/skill-load';
import {
	defaultAllowedOpsForMode,
	isSupportedOp,
	isWriteOp,
	requiredScopeModeForOp
} from './agent-call-policy';
import { CalendarExecutor } from '$lib/services/agentic-chat/tools/core/executors/calendar-executor';
import type { SecurityEventLogOptions } from '$lib/server/security-event-logger';
import type { ActivityLogActorContext } from '$lib/services/async-activity-logger';

type ToolHelpFormat = 'short' | 'full';

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * The permission tools validate with zod, whose message is a JSON dump of issues
 * ("[{\"code\":\"invalid_type\",...}]") that reads to an agent like noise. Say which
 * argument is wrong in one sentence instead.
 */
function readableArgumentError(error: unknown): string | null {
	if (!(error instanceof Error) || error.name !== 'ZodError') return null;
	const issues = (error as { issues?: unknown }).issues;
	if (!Array.isArray(issues) || !issues.length) return null;
	const parts = issues.slice(0, 5).map((issue) => {
		const where =
			isRecord(issue) && Array.isArray(issue.path) && issue.path.length
				? issue.path.join('.')
				: 'arguments';
		const keys =
			isRecord(issue) && Array.isArray(issue.keys) && issue.keys.length
				? `unsupported field(s) ${issue.keys.join(', ')}`
				: isRecord(issue) && typeof issue.message === 'string'
					? issue.message
					: 'invalid';
		return `${where}: ${keys}`;
	});
	return `Invalid arguments. ${parts.join('; ')}.`;
}

const EXTERNAL_DISCOVERY_TOOL_NAMES = new Set<BuildosAgentDiscoveryToolName>([
	'skill_load',
	'tool_search',
	'tool_schema'
]);

// ---------------------------------------------------------------------------
// Port adapters + dependency wiring
// ---------------------------------------------------------------------------

/**
 * CalendarPort adapter: builds the concrete CalendarExecutor from the execution
 * params. Mirrors the previous behavior where a fresh executor was created per
 * op call.
 */
function createCalendarPort(params: {
	admin: any;
	userId: string;
	callerId?: string;
	callSessionId?: string;
}): CalendarPort {
	const activityLogActorContext: ActivityLogActorContext | undefined =
		params.callerId || params.callSessionId
			? {
					externalAgentCallerId: params.callerId ?? null,
					agentCallSessionId: params.callSessionId ?? null
				}
			: undefined;

	return new CalendarExecutor({
		supabase: params.admin,
		userId: params.userId,
		sessionId: params.callSessionId,
		fetchFn: fetch,
		getActorId: () => ensureActorId(params.admin, params.userId),
		getAdminSupabase: () => params.admin,
		getAuthHeaders: async () => ({
			'Content-Type': 'application/json',
			'X-Change-Source': 'agent_call'
		}),
		activityLogActorContext
	});
}

/**
 * TaskSyncPort adapter: wraps TaskEventSyncService for the shared dispatcher.
 */
function createTaskSyncPort(admin: any): TaskSyncPort {
	const sync = new TaskEventSyncService(admin, { agentAccess: true });
	return {
		syncTaskEvents: sync.syncTaskEvents.bind(sync) as TaskSyncPort['syncTaskEvents'],
		// Archive and restore follow the app's confirm: whoever created an event owns it.
		archiveTaskEvents: (params) =>
			removeTaskCalendarEvents({ supabase: admin, agentAccess: true, ...params }),
		restoreTaskEvents: (params) =>
			restoreTaskCalendarEvents({ supabase: admin, agentAccess: true, ...params })
	};
}

/**
 * Builds the web tool registry's op map merged with the gateway custom ops, in
 * the shape the shared registry builder expects.
 */
function getRegistryOps(): Record<string, RegistryOp> {
	return getToolRegistry().ops;
}

function getRegistryVersion(): string {
	return getToolRegistry().version;
}

/**
 * Web-local wrapper that supplies the registry dependencies the shared registry
 * builder needs. Keeps discovery call sites unchanged.
 */
function buildExternalGatewayRegistry(scope: AgentCallScope): ExternalGatewayRegistry {
	return buildExternalGatewayRegistryCore(scope, getRegistryOps(), getRegistryVersion());
}

/**
 * Executes a gateway op against the shared dispatcher, wiring the web registry
 * and the concrete calendar/task-sync ports.
 */
async function runGatewayOp(params: {
	admin: any;
	userId: string;
	callerId?: string;
	oauthGrantId?: string;
	projectScopeMode?: BuildosAgentProjectScopeMode;
	callSessionId?: string;
	scope: AgentCallScope;
	arguments?: Record<string, unknown>;
	securityEventOptions?: SecurityEventLogOptions;
}): Promise<Record<string, unknown>> {
	const response = await executeGatewayOp({
		...params,
		registryOps: getRegistryOps(),
		registryVersion: getRegistryVersion(),
		calendar: createCalendarPort({
			admin: params.admin,
			userId: params.userId,
			callerId: params.callerId,
			callSessionId: params.callSessionId
		}),
		taskSync: createTaskSyncPort(params.admin)
	});
	notifyNewKnowledgeAsk(params.admin, params.arguments?.op, response);
	return response;
}

/**
 * Tasker 168: a brand-new ask an agent sent to see more of someone's knowledge entry emails
 * the entry's owner, like the web Ask button (the email never names the entry or a value).
 * A merged or refused ask sends nothing. Fire and forget; the sender never throws.
 */
function notifyNewKnowledgeAsk(admin: any, op: unknown, response: Record<string, unknown>): void {
	if (op !== 'knowledge.request_access' || response.ok !== true) return;
	const result = isRecord(response.result) ? response.result : null;
	const ask = result && isRecord(result.knowledge_ask) ? result.knowledge_ask : null;
	if (!ask || ask.new_request !== true || typeof ask.id !== 'string') return;
	void sendShareAskedEmail(ask.id, { admin });
}

// ---------------------------------------------------------------------------
// Discovery surface (web-only)
// ---------------------------------------------------------------------------

export function getBuildosAgentGatewayTools(scope: AgentCallScope): BuildosAgentToolDefinition[] {
	const discoveryTools = GATEWAY_TOOL_DEFINITIONS.filter((tool) =>
		EXTERNAL_DISCOVERY_TOOL_NAMES.has(tool.function.name as BuildosAgentDiscoveryToolName)
	).map((tool) => ({
		name: tool.function.name,
		description: tool.function.description,
		inputSchema: tool.function.parameters
	}));

	const registry = buildExternalGatewayRegistry(scope);
	const directTools = Object.values(registry.ops).map((entry) => ({
		name: entry.tool_name,
		description: buildExternalToolDescription(entry),
		inputSchema: buildExternalDirectToolSchema(entry)
	}));

	return [
		...discoveryTools,
		...directTools,
		...PERMISSION_CONTROL_TOOLS,
		...PEOPLE_TOOLS,
		...AGENT_STATUS_TOOLS
	];
}

/** Field descriptions in the chat catalog that name chat-only tools or chat context. */
const EXTERNAL_FIELD_DESCRIPTION_REWRITES: Array<[string, string]> = [
	[
		'section is a heading anchor from get_document_outline (or the exact heading text).',
		'section is the exact heading text from the document.'
	],
	[' (in a project chat, that project)', '']
];

function rewriteFieldDescriptions(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(rewriteFieldDescriptions);
	if (!isRecord(value)) return value;
	const out: Record<string, unknown> = {};
	for (const [key, child] of Object.entries(value)) {
		if (key === 'description' && typeof child === 'string') {
			out[key] = EXTERNAL_FIELD_DESCRIPTION_REWRITES.reduce(
				(text, [from, to]) => text.replace(from, to),
				child
			);
		} else {
			out[key] = rewriteFieldDescriptions(child);
		}
	}
	return out;
}

function buildExternalDirectToolSchema(entry: ExternalGatewayRegistryEntry): ToolJsonObjectSchema {
	const schema = rewriteFieldDescriptions(
		cloneSchema(entry.parameters_schema)
	) as ToolJsonObjectSchema;
	if (!isWriteOp(entry.op)) {
		return schema;
	}

	return {
		...schema,
		properties: {
			...schema.properties,
			idempotency_key: {
				type: 'string',
				description:
					'Optional stable key for safely retrying the same external write without duplicating it.'
			},
			dry_run: {
				type: 'boolean',
				description: 'Return the validated write payload without mutating BuildOS.'
			}
		}
	};
}

function cloneSchema(schema: ToolJsonObjectSchema): ToolJsonObjectSchema {
	return structuredClone(schema);
}

function findExternalDirectTool(
	scope: AgentCallScope,
	toolName: string
): ExternalGatewayRegistryEntry | null {
	const registry = buildExternalGatewayRegistry(scope);
	return Object.values(registry.ops).find((entry) => entry.tool_name === toolName) ?? null;
}

function buildDirectToolGatewayArguments(
	entry: ExternalGatewayRegistryEntry,
	args: Record<string, unknown> | undefined
): Record<string, unknown> {
	const input = { ...(args ?? {}) };
	const idempotencyKey =
		typeof input.idempotency_key === 'string' && input.idempotency_key.trim()
			? input.idempotency_key.trim()
			: undefined;
	const dryRun = input.dry_run === true;
	delete input.idempotency_key;
	delete input.dry_run;

	return {
		op: entry.op,
		args: input,
		...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
		...(dryRun ? { dry_run: true } : {})
	};
}

function normalizeToolSearchFilterArgs(args: Record<string, unknown> | undefined): {
	query: string;
	group?: ToolSearchOptions['group'];
	kind?: 'read' | 'write';
	entity?: string;
	capability?: string;
	limit: number;
} {
	return {
		query: typeof args?.query === 'string' ? args.query.trim() : '',
		capability:
			typeof args?.capability === 'string' && args.capability.trim()
				? args.capability.trim()
				: undefined,
		group:
			args?.group === 'onto' ||
			args?.group === 'util' ||
			args?.group === 'cal' ||
			args?.group === 'email' ||
			args?.group === 'search' ||
			args?.group === 'x'
				? args.group
				: undefined,
		kind:
			args?.kind === 'read' || args?.kind === 'write'
				? (args.kind as 'read' | 'write')
				: undefined,
		entity:
			typeof args?.entity === 'string' && args.entity.trim() ? args.entity.trim() : undefined,
		limit: clampLimit(args?.limit, 8, 1, 25)
	};
}

function buildExternalToolSearchMatch(
	entry: ExternalGatewayRegistryEntry
): Record<string, unknown> {
	return {
		op: entry.op,
		summary: summarizeDescription(buildExternalToolDescription(entry)),
		group: entry.group,
		kind: entry.kind,
		entity: entry.entity,
		action: entry.action,
		tool_name: entry.tool_name,
		related_skills: []
	};
}

function mergeScopedToolSearchMatches(params: {
	payloadMatches: unknown[];
	registry: ExternalGatewayRegistry;
	args: Record<string, unknown> | undefined;
}): Record<string, unknown>[] {
	const filters = normalizeToolSearchFilterArgs(params.args);
	const prefersWrites = toolSearchQueryHasWriteIntent(filters.query);
	const internalRegistry = getToolRegistry();
	const scopedInternalMatches = params.payloadMatches.filter((match) => {
		const op =
			typeof (match as { op?: unknown }).op === 'string' ? (match as { op: string }).op : '';
		return Boolean(op) && Boolean(params.registry.ops[op]);
	}) as Record<string, unknown>[];
	const existingOps = new Set(
		scopedInternalMatches
			.map((match) => match.op)
			.filter((op): op is string => typeof op === 'string' && op.length > 0)
	);

	const customMatches = filters.capability
		? []
		: Object.values(params.registry.ops)
				.filter((entry) => !internalRegistry.ops[entry.op])
				.filter((entry) => {
					if (existingOps.has(entry.op)) return false;
					if (filters.group && entry.group !== filters.group) return false;
					if (filters.kind && entry.kind !== filters.kind) return false;
					if (filters.entity && entry.entity !== filters.entity) return false;
					return true;
				})
				.map((entry) => ({
					entry,
					score: computeToolMatchScore(entry, filters.query)
				}))
				.filter(({ score }) => score > 0)
				.sort((a, b) => {
					if (b.score !== a.score) return b.score - a.score;
					if (prefersWrites && a.entry.kind !== b.entry.kind) {
						return a.entry.kind === 'write' ? -1 : 1;
					}
					return a.entry.op.localeCompare(b.entry.op);
				})
				.map(({ entry }) => buildExternalToolSearchMatch(entry));

	return [...scopedInternalMatches, ...customMatches].slice(0, filters.limit);
}

function findKnownExternalCustomTool(toolName: string): RegistryOp | null {
	return (
		Object.values(EXTERNAL_CUSTOM_OPS).find((entry) => entry?.tool_name === toolName) ?? null
	);
}

function buildMinimalArgsTemplate(schema: ToolJsonObjectSchema): Record<string, unknown> {
	const required = new Set(schema.required ?? []);
	const template: Record<string, unknown> = {};

	for (const [name, definition] of Object.entries(schema.properties)) {
		if (!required.has(name)) {
			continue;
		}

		const type = Array.isArray(definition.type) ? definition.type[0] : definition.type;
		if (name.endsWith('_id')) {
			template[name] = `<${name}>`;
			continue;
		}

		if (type === 'number' || type === 'integer') {
			template[name] = 1;
			continue;
		}

		if (type === 'object') {
			template[name] = {};
			continue;
		}

		template[name] = `<${name}>`;
	}

	return template;
}

function buildExternalOpHelp(
	entry: ExternalGatewayRegistryEntry,
	format: ToolHelpFormat,
	includeSchemas: boolean,
	includeExamples: boolean
): Record<string, unknown> {
	const schema = buildExternalDirectToolSchema(entry);
	const required = schema.required ?? [];
	const args = Object.entries(schema.properties).map(([name, definition]) => ({
		name,
		type: Array.isArray(definition.type)
			? definition.type.join(' | ')
			: (definition.type ?? 'any'),
		required: required.includes(name),
		description: definition.description
	}));
	const minimalArgs = buildMinimalArgsTemplate(schema);

	const help: Record<string, unknown> = {
		type: 'op',
		op: entry.op,
		tool_name: entry.tool_name,
		callable_tool: entry.tool_name,
		kind: entry.kind,
		summary: summarizeDescription(buildExternalToolDescription(entry)),
		usage: `${entry.tool_name}({ ... })`,
		required_scope_mode: entry.required_scope_mode,
		required_args: required,
		args
	};

	if (includeSchemas) {
		help.schema = schema;
	}

	if (includeExamples) {
		help.example_tool_call = {
			name: entry.tool_name,
			arguments: minimalArgs
		};
	}

	if (format === 'full') {
		help.description = buildExternalToolDescription(entry);
	}

	return help;
}

const PROJECT_NOT_GRANTED_TO_CONNECTOR = 'project_not_granted_to_connector';

/**
 * The shared gateway cannot know the public origin or the grant route, so it
 * reports `project_not_granted_to_connector` (and `access_needed.link` for any wall
 * the person can clear); this adds the links the agent can hand to the user.
 */
export function attachConnectorGrantLinks(
	result: Record<string, unknown>,
	params: { origin?: string; callerId?: string }
): Record<string, unknown> {
	const { origin, callerId } = params;

	const error = isRecord(result.error) ? result.error : null;
	const errorDetails = error && isRecord(error.details) ? error.details : null;
	if (errorDetails && isRecord(errorDetails.access_needed)) {
		const projectId =
			typeof errorDetails.project_id === 'string' ? errorDetails.project_id : undefined;
		return {
			...result,
			error: {
				...error,
				details: {
					...errorDetails,
					...(origin &&
					callerId &&
					errorDetails.reason === PROJECT_NOT_GRANTED_TO_CONNECTOR
						? { grant_url: buildConnectorGrantUrl({ origin, callerId, projectId }) }
						: {}),
					access_needed: linkAccessNeeded(errorDetails.access_needed, {
						origin,
						callerId
					})
				}
			}
		};
	}
	if (!origin || !callerId) return result;
	if (errorDetails?.reason === PROJECT_NOT_GRANTED_TO_CONNECTOR) {
		const projectId =
			typeof errorDetails.project_id === 'string' ? errorDetails.project_id : undefined;
		return {
			...result,
			error: {
				...error,
				details: {
					...errorDetails,
					grant_url: buildConnectorGrantUrl({ origin, callerId, projectId })
				}
			}
		};
	}

	const payload = isRecord(result.result) ? result.result : null;
	const connectorScope =
		payload && isRecord(payload.connector_scope) ? payload.connector_scope : null;
	if (connectorScope?.reason === PROJECT_NOT_GRANTED_TO_CONNECTOR) {
		return {
			...result,
			result: {
				...payload,
				connector_scope: {
					...connectorScope,
					grant_url: buildConnectorGrantUrl({ origin, callerId })
				}
			}
		};
	}

	return result;
}

/**
 * A read-only connection calling a write tool: the person can allow changes in one
 * tap (static keys) or by reconnecting (OAuth). Nothing for any other refusal.
 */
function readOnlyConnectionWall(
	params: {
		scope: AgentCallScope;
		oauthGrantId?: string;
		arguments?: Record<string, unknown>;
	},
	op: string
): Record<string, unknown> {
	if (params.scope.mode === 'read_write' || requiredScopeModeForOp(op) !== 'read_write') {
		return {};
	}
	const projectId =
		typeof params.arguments?.project_id === 'string' &&
		Array.isArray(params.scope.project_ids) &&
		params.scope.project_ids.includes(params.arguments.project_id)
			? params.arguments.project_id
			: null;
	return {
		reason: 'connection_read_only',
		access_needed: buildAccessNeeded({
			wall: 'connection_read_only',
			projectId,
			connectionReadOnly: true,
			viaOAuth: Boolean(params.oauthGrantId)
		})
	};
}

export async function executeBuildosAgentGatewayTool(params: {
	credential?: AgentCredentialReference;
	admin: any;
	userId: string;
	callerId?: string;
	oauthGrantId?: string;
	projectScopeMode?: BuildosAgentProjectScopeMode;
	callSessionId?: string;
	scope: AgentCallScope;
	toolName: string;
	arguments?: Record<string, unknown>;
	securityEventOptions?: SecurityEventLogOptions;
	/** Public origin used to build owner-facing grant links in scope denials. */
	connectorOrigin?: string;
}): Promise<Record<string, unknown>> {
	if (AGENT_STATUS_TOOL_NAMES.has(params.toolName)) {
		return executeAgentStatusTool({
			admin: params.admin,
			userId: params.userId,
			callerId: params.callerId,
			callSessionId: params.callSessionId,
			scope: params.scope,
			arguments: params.arguments
		});
	}
	if (PEOPLE_TOOL_NAMES.has(params.toolName)) {
		return executePeopleTool({
			admin: params.admin,
			userId: params.userId,
			callerId: params.callerId,
			oauthGrantId: params.oauthGrantId,
			scope: params.scope,
			toolName: params.toolName,
			arguments: params.arguments,
			connectorOrigin: params.connectorOrigin
		});
	}
	if (params.credential) {
		const permissions = new PermissionRequestService(
			params.admin,
			params.credential,
			params.scope,
			params.connectorOrigin,
			{ userId: params.userId, projectScopeMode: params.projectScopeMode }
		);
		try {
			if (PERMISSION_CONTROL_TOOLS.some((t) => t.name === params.toolName))
				return {
					ok: true,
					...(await permissions.control(params.toolName, params.arguments ?? {}))
				};
			const known = getToolRegistry().byToolName[params.toolName];
			const op = known ? normalizeGatewayOpName(known.op) : '';
			if (op === 'onto.document.update' || op === 'onto.task.update') {
				const kind = op === 'onto.document.update' ? 'document' : 'task';
				const args = { ...params.arguments };
				const id = args[`${kind}_id`] ?? args.id;
				const key = args.idempotency_key;
				const changes = { ...args };
				delete changes.idempotency_key;
				delete changes[`${kind}_id`];
				delete changes.id;
				delete changes.dry_run;
				const proposal = { kind, target_id: id, changes };
				const legacyCandidate =
					findExternalDirectTool(params.scope, params.toolName) &&
					params.scope.mode === 'read_write';
				// A receipt survives later changes to base access or the target's project.
				// Check a scoped retry before loading the target to select the legacy route.
				if (legacyCandidate && key !== undefined && !args.dry_run) {
					const replay = await permissions.replay(proposal, key);
					if (replay) return { ok: true, ...replay };
				}
				const target = legacyCandidate
					? (
							await params.admin
								.from(kind === 'document' ? 'onto_documents' : 'onto_tasks')
								.select('project_id')
								.eq('id', id)
								.maybeSingle()
						).data
					: null;
				const legacy =
					legacyCandidate &&
					target &&
					params.scope.write_project_ids?.includes(target.project_id);
				if (!legacy && args.dry_run) {
					// Point at request_buildos_permission only when the edit-request lane is
					// on for this connection; otherwise the gateway's refusal below says what
					// is in the way (missing record, no write access).
					const grants = await permissions.grants().catch(() => null);
					if (grants?.length)
						return {
							ok: false,
							error: {
								code: 'UNSUPPORTED',
								message: 'Use request_buildos_permission to review a proposed edit.'
							}
						};
				} else if (!legacy) {
					try {
						return { ok: true, ...(await permissions.apply(proposal, key)) };
					} catch (applyError) {
						// No scoped grant covers this edit: the gateway refuses it below and
						// says what is in the way (tasker 140) instead of a dead end.
						if (
							!(applyError instanceof PermissionRequestError) ||
							!applyError.noScopedGrant
						) {
							throw applyError;
						}
					}
				}
			}
		} catch (error) {
			return {
				ok: false,
				error: {
					code:
						error &&
						typeof error === 'object' &&
						'code' in error &&
						!readableArgumentError(error)
							? error.code
							: 'INVALID_ARGUMENTS',
					message:
						readableArgumentError(error) ??
						(error instanceof Error ? error.message : 'Permission request failed')
				}
			};
		}
	}

	switch (params.toolName) {
		case 'skill_load': {
			const format =
				params.arguments?.format === 'full' || params.arguments?.format === 'short'
					? params.arguments.format
					: undefined;
			return loadSkill(
				typeof params.arguments?.skill === 'string'
					? params.arguments.skill
					: typeof params.arguments?.id === 'string'
						? params.arguments.id
						: typeof params.arguments?.path === 'string'
							? params.arguments.path
							: '',
				{
					format,
					include_examples: params.arguments?.include_examples !== false,
					surface: 'external_agent'
				}
			) as Record<string, unknown>;
		}
		case 'tool_search': {
			const registry = buildExternalGatewayRegistry(params.scope);
			const filters = normalizeToolSearchFilterArgs(params.arguments);
			const payload = searchToolRegistry({
				query: filters.query || undefined,
				capability: filters.capability,
				group: filters.group,
				kind: filters.kind,
				entity: filters.entity,
				limit: filters.limit,
				surface: 'external'
			}) as Record<string, unknown>;
			const matches = mergeScopedToolSearchMatches({
				payloadMatches: Array.isArray(payload.matches) ? payload.matches : [],
				registry,
				args: params.arguments
			});
			const { no_matches: _internalNoMatches, ...basePayload } = payload;
			return {
				...basePayload,
				version: registry.version,
				total_matches: matches.length,
				matches,
				...(matches.length === 0
					? {
							no_matches: buildToolSearchNoMatchesPayload(Object.values(registry.ops))
						}
					: {}),
				next_step:
					matches.length > 0
						? 'Pick the best candidate op/tool. Call tool_schema before first-time or complex writes, then call the direct tool by name.'
						: payload.next_step
			};
		}
		case 'tool_schema': {
			const requestedOp =
				typeof params.arguments?.op === 'string'
					? params.arguments.op
					: typeof params.arguments?.path === 'string'
						? params.arguments.path
						: '';
			const canonicalOp = normalizeGatewayOpName(requestedOp);
			const registry = buildExternalGatewayRegistry(params.scope);
			const entry = registry.ops[canonicalOp];
			if (!entry) {
				return buildExecError(
					requestedOp,
					isSupportedOp(canonicalOp) ? 'FORBIDDEN' : 'NOT_FOUND',
					isSupportedOp(canonicalOp)
						? `Op ${canonicalOp} is outside the granted BuildOS call scope`
						: `Unknown op: ${requestedOp}`,
					isSupportedOp(canonicalOp) ? canonicalOp : 'root'
				);
			}
			return {
				...buildExternalOpHelp(
					entry,
					'full',
					params.arguments?.include_schema !== false,
					params.arguments?.include_examples !== false
				),
				type: 'tool_schema'
			} as Record<string, unknown>;
		}
		default:
			break;
	}

	const directEntry = findExternalDirectTool(params.scope, params.toolName);
	if (directEntry) {
		const { connectorOrigin, ...gatewayParams } = params;
		const result = await runGatewayOp({
			...gatewayParams,
			arguments: buildDirectToolGatewayArguments(directEntry, params.arguments)
		});
		return attachConnectorGrantLinks(result, {
			origin: connectorOrigin,
			callerId: params.callerId
		});
	}

	const outsideScope = (op: string) =>
		attachConnectorGrantLinks(
			buildExecError(
				op,
				'FORBIDDEN',
				`Tool ${params.toolName} is outside the granted BuildOS call scope`,
				op,
				{
					granted_scope_mode: params.scope.mode,
					required_scope_mode: requiredScopeModeForOp(op),
					allowed_ops:
						params.scope.allowed_ops ?? defaultAllowedOpsForMode(params.scope.mode),
					...readOnlyConnectionWall(params, op)
				}
			),
			{ origin: params.connectorOrigin, callerId: params.callerId }
		);

	const customEntry = findKnownExternalCustomTool(params.toolName);
	if (customEntry && isSupportedOp(customEntry.op)) {
		return outsideScope(customEntry.op);
	}

	const registryEntry = getToolRegistry().byToolName[params.toolName];
	const canonicalOp = registryEntry ? normalizeGatewayOpName(registryEntry.op) : '';
	if (canonicalOp && isSupportedOp(canonicalOp)) {
		return outsideScope(canonicalOp);
	}

	return buildExecError(
		params.toolName,
		'NOT_FOUND',
		`Unsupported BuildOS tool: ${params.toolName}.`,
		'root'
	);
}
