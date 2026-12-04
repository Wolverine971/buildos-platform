// apps/web/src/lib/server/agent-call/mcp-connector.service.test.ts
import { requireTestValue } from '$lib/test-helpers/require-test-value';
import { createHash } from 'crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BuildosRemoteMcpClient } from '../../../../../../packages/buildos-mcp-server/src/client';
import { FakeDb } from './cross-user-isolation.test-helpers';
import * as adminClient from '$lib/supabase/admin';
import { PATCH as patchCaller } from '../../../routes/api/agent-call/callers/+server';

// Spies for the two collaborators that touch the database. The connector test
// owns the MCP protocol layer (auth dispatch, response shaping, error codes);
// gateway execution and call-session creation have their own coverage, so we
// stub them here and keep the rest of each module real via importActual.
const gatewayMocks = vi.hoisted(() => ({
	executeBuildosAgentGatewayTool: vi.fn()
}));
const sessionMocks = vi.hoisted(() => ({
	createMcpCallSession: vi.fn()
}));

vi.mock('./external-tool-gateway', async (importActual) => {
	const actual = await importActual<typeof import('./external-tool-gateway')>();
	return {
		...actual,
		executeBuildosAgentGatewayTool: gatewayMocks.executeBuildosAgentGatewayTool
	};
});

vi.mock('./oauth-connector.service', async (importActual) => {
	const actual = await importActual<typeof import('./oauth-connector.service')>();
	return {
		...actual,
		createMcpCallSession: sessionMocks.createMcpCallSession
	};
});

vi.mock('./project-access.service', () => ({
	resolveEffectiveAgentProjectScope: vi.fn(async ({ scope }) => scope)
}));

import {
	accessConsentInputRequired,
	handleBuildosMcpGet,
	handleBuildosMcpPost,
	isAllowedMcpOrigin
} from './mcp-connector.service';

const MCP_URL = new URL('https://build-os.com/mcp/buildos');
const STATIC_KEY_HEADER = { Authorization: 'Bearer boca_static_test_key' };
const MODERN_MCP_PROTOCOL_VERSION = '2026-07-28';
const REVOKED_OAUTH_TOKEN = 'bo_at_revoked_test_token';
const MODERN_MCP_META = {
	'io.modelcontextprotocol/protocolVersion': MODERN_MCP_PROTOCOL_VERSION,
	'io.modelcontextprotocol/clientInfo': { name: 'buildos-connector-test', version: '1.0.0' },
	'io.modelcontextprotocol/clientCapabilities': {}
};
const WRITE_BUNDLE_TOOLS = [
	'create_onto_task',
	'update_onto_task',
	'create_onto_document',
	'update_onto_document'
];

/**
 * Minimal chainable Supabase admin stub. Each `from(table)` resolves to the
 * configured result for that table, supporting `.select().eq().maybeSingle()`
 * and `.update().eq()` (awaited directly).
 */
function makeAdmin(results: Record<string, { data: unknown; error: unknown }>) {
	return {
		from(table: string) {
			const result = results[table] ?? { data: null, error: null };
			const builder: Record<string, unknown> = {
				select: () => builder,
				update: () => builder,
				insert: () => builder,
				eq: () => builder,
				maybeSingle: async () => result,
				single: async () => result,
				then: (resolve: (value: unknown) => unknown) => resolve(result)
			};
			return builder;
		}
	};
}

/**
 * Admin stub where the OAuth access-token lookup misses and the static-key
 * fallback finds a trusted external_agent_caller carrying `policy`.
 */
function staticKeyAdmin(policy: Record<string, unknown>) {
	return makeAdmin({
		agent_oauth_access_tokens: { data: null, error: null },
		external_agent_callers: {
			data: {
				id: 'caller-1',
				user_id: 'user-1',
				provider: 'claude-code',
				caller_key: 'claude-code:local:test',
				status: 'trusted',
				policy
			},
			error: null
		}
	});
}

function mcpPost(
	admin: unknown,
	body: unknown,
	headers: Record<string, string> = {}
): Promise<Response> {
	return handleBuildosMcpPost({
		admin,
		request: new Request(MCP_URL.href, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', ...headers },
			body: typeof body === 'string' ? body : JSON.stringify(body)
		}),
		url: MCP_URL
	});
}

function mcpGet(admin: unknown, headers: Record<string, string> = {}): Promise<Response> {
	return handleBuildosMcpGet({
		admin,
		request: new Request(MCP_URL.href, { method: 'GET', headers }),
		url: MCP_URL
	});
}

function modernMcpPost(
	admin: unknown,
	method: string,
	params: Record<string, unknown> = {},
	headers: Record<string, string> = {}
): Promise<Response> {
	return mcpPost(
		admin,
		{
			jsonrpc: '2.0',
			id: 20260728,
			method,
			params: { ...params, _meta: MODERN_MCP_META }
		},
		{
			...STATIC_KEY_HEADER,
			'MCP-Protocol-Version': MODERN_MCP_PROTOCOL_VERSION,
			'Mcp-Method': method,
			...headers
		}
	);
}

function mcpPostProfile(
	admin: unknown,
	body: unknown,
	profile: string,
	headers: Record<string, string> = {}
): Promise<Response> {
	const url = new URL(`https://build-os.com/mcp/buildos?profile=${profile}`);
	return handleBuildosMcpPost({
		admin,
		request: new Request(url.href, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', ...headers },
			body: JSON.stringify(body)
		}),
		url
	});
}

/** Admin stub where both the OAuth and static-key lookups miss. */
function missAdmin() {
	return makeAdmin({
		agent_oauth_access_tokens: { data: null, error: null },
		external_agent_callers: { data: null, error: null }
	});
}

function revokedOAuthAdmin() {
	return makeAdmin({
		agent_oauth_access_tokens: {
			data: {
				id: 'token-revoked',
				grant_id: 'grant-revoked',
				external_agent_caller_id: 'caller-revoked',
				token_hash: createHash('sha256').update(REVOKED_OAUTH_TOKEN).digest('hex'),
				resource: MCP_URL.href,
				scope: 'buildos.read',
				expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
				revoked_at: null
			},
			error: null
		},
		agent_oauth_grants: {
			data: {
				id: 'grant-revoked',
				status: 'revoked',
				scope_mode: 'read_only',
				allowed_ops: [],
				allowed_project_ids: null
			},
			error: null
		},
		external_agent_callers: {
			data: {
				id: 'caller-revoked',
				user_id: 'user-1',
				status: 'trusted',
				policy: { scope_mode: 'read_only' }
			},
			error: null
		}
	});
}

describe('BuildOS MCP connector endpoint helpers', () => {
	beforeEach(() => {
		gatewayMocks.executeBuildosAgentGatewayTool.mockReset();
		sessionMocks.createMcpCallSession.mockReset();
		sessionMocks.createMcpCallSession.mockResolvedValue('session-test');
	});

	describe('authentication', () => {
		it('returns an OAuth challenge from an unauthenticated GET', async () => {
			const response = await mcpGet(missAdmin());

			expect(response.status).toBe(401);
			expect(response.headers.get('WWW-Authenticate')).toContain(
				'https://build-os.com/.well-known/oauth-protected-resource/mcp/buildos'
			);
			expect(response.headers.get('WWW-Authenticate')).toContain(
				'scope="buildos.read buildos.write offline_access"'
			);
			expect(response.headers.get('WWW-Authenticate')).toContain('offline_access');
		});

		it('points the ChatGPT lookup client to matching read-only discovery on GET and POST', async () => {
			const profile = 'chatgpt_data_app';
			const url = new URL(MCP_URL.href + '?profile=' + profile);
			const get = await handleBuildosMcpGet({
				admin: missAdmin(),
				request: new Request(url),
				url
			});
			const post = await mcpPostProfile(
				missAdmin(),
				{ jsonrpc: '2.0', id: 1, method: 'tools/list' },
				profile
			);
			for (const response of [get, post]) {
				expect(response.status).toBe(401);
				expect(response.headers.get('WWW-Authenticate')).toContain(
					'scope="buildos.read offline_access"'
				);
				expect(response.headers.get('WWW-Authenticate')).toContain(
					'oauth-protected-resource/mcp/buildos?profile=chatgpt_data_app"'
				);
			}
			expect((await get.json()).resource).toBe(url.href);
		});

		it('returns 405 for an authenticated GET because v1 offers no SSE stream', async () => {
			const response = await mcpGet(
				staticKeyAdmin({ scope_mode: 'read_only' }),
				STATIC_KEY_HEADER
			);

			expect(response.status).toBe(405);
			expect(response.headers.get('Allow')).toContain('POST');
		});

		it('returns an OAuth challenge for JSON-RPC calls without a bearer token', async () => {
			const response = await mcpPost({}, { jsonrpc: '2.0', id: 1, method: 'tools/list' });

			expect(response.status).toBe(401);
			expect(response.headers.get('WWW-Authenticate')).toContain(
				'scope="buildos.read buildos.write offline_access"'
			);
			expect(response.headers.get('WWW-Authenticate')).toContain('offline_access');
			const body = await response.json();
			expect(body.error.code).toBe(-32001);
		});

		it('authenticates a static BuildOS agent key (boca_) that is unknown to OAuth', async () => {
			// OAuth lookup misses (no access token row); the static-key fallback finds a
			// trusted external_agent_caller and tools/list succeeds.
			const response = await mcpPost(
				staticKeyAdmin({ scope_mode: 'read_only' }),
				{ jsonrpc: '2.0', id: 7, method: 'tools/list' },
				STATIC_KEY_HEADER
			);

			expect(response.status).toBe(200);
			const body = await response.json();
			expect(body.error).toBeUndefined();
			expect(Array.isArray(body.result.tools)).toBe(true);
			expect(body.result.tools.length).toBeGreaterThan(0);
		});

		it('still returns an OAuth challenge when both OAuth and static-key auth miss', async () => {
			const admin = makeAdmin({
				agent_oauth_access_tokens: { data: null, error: null },
				external_agent_callers: { data: null, error: null }
			});

			const response = await mcpPost(
				admin,
				{ jsonrpc: '2.0', id: 8, method: 'tools/list' },
				{ Authorization: 'Bearer boca_unknown_key' }
			);

			expect(response.status).toBe(401);
			const body = await response.json();
			expect(body.error.code).toBe(-32001);
		});

		it('treats revoked connections as invalid credentials for legacy and modern requests', async () => {
			const authorization = `Bearer ${REVOKED_OAUTH_TOKEN}`;
			const responses = await Promise.all([
				mcpPost(
					revokedOAuthAdmin(),
					{ jsonrpc: '2.0', id: 9, method: 'tools/list' },
					{ Authorization: authorization }
				),
				modernMcpPost(
					revokedOAuthAdmin(),
					'server/discover',
					{},
					{ Authorization: authorization }
				)
			]);

			for (const response of responses) {
				expect(response.status).toBe(401);
				const challenge = response.headers.get('WWW-Authenticate');
				expect(challenge).not.toContain('error="insufficient_scope"');
				expect(challenge).not.toContain('buildos.write');
				expect(challenge).toContain(
					'resource_metadata="https://build-os.com/.well-known/oauth-protected-resource/mcp/buildos"'
				);
			}
		});
	});

	describe('tools/call', () => {
		it('returns content + structuredContent for a successful read tool and wires the gateway correctly', async () => {
			const result = { ok: true, projects: [{ id: 'p1', name: 'Demo' }] };
			gatewayMocks.executeBuildosAgentGatewayTool.mockResolvedValue(result);

			const response = await mcpPost(
				staticKeyAdmin({ scope_mode: 'read_only' }),
				{
					jsonrpc: '2.0',
					id: 10,
					method: 'tools/call',
					params: { name: 'list_onto_projects', arguments: { limit: 5 } }
				},
				STATIC_KEY_HEADER
			);

			expect(response.status).toBe(200);
			const body = await response.json();
			expect(body.error).toBeUndefined();
			expect(body.result.content).toEqual([
				{ type: 'text', text: JSON.stringify(result, null, 2) }
			]);
			expect(body.result.structuredContent).toEqual(result);
			expect(body.result.isError).toBeUndefined();

			// A call session is created and the gateway is invoked with the scoped caller.
			expect(sessionMocks.createMcpCallSession).toHaveBeenCalledTimes(1);
			expect(gatewayMocks.executeBuildosAgentGatewayTool).toHaveBeenCalledTimes(1);
			const callArgs = requireTestValue(
				gatewayMocks.executeBuildosAgentGatewayTool.mock.calls[0]
			)[0];
			expect(callArgs.toolName).toBe('list_onto_projects');
			expect(callArgs.arguments).toEqual({ limit: 5 });
			expect(callArgs.userId).toBe('user-1');
			expect(callArgs.callerId).toBe('caller-1');
			expect(callArgs.callSessionId).toBe('session-test');
			expect(callArgs.scope.mode).toBe('read_only');
			// Scope denials need the public origin to build a one-click grant link.
			expect(callArgs.connectorOrigin).toBe('https://build-os.com');
		});

		it('sets isError when the gateway returns a tool-level failure', async () => {
			gatewayMocks.executeBuildosAgentGatewayTool.mockResolvedValue({
				ok: false,
				error: { code: 'NOT_FOUND', message: 'missing' }
			});

			const response = await mcpPost(
				staticKeyAdmin({ scope_mode: 'read_only' }),
				{
					jsonrpc: '2.0',
					id: 11,
					method: 'tools/call',
					params: { name: 'get_onto_project', arguments: { project_id: 'x' } }
				},
				STATIC_KEY_HEADER
			);

			expect(response.status).toBe(200);
			const body = await response.json();
			expect(body.result.isError).toBe(true);
			expect(body.result.structuredContent).toEqual({
				ok: false,
				error: { code: 'NOT_FOUND', message: 'missing' }
			});
		});

		it('rejects tools/call without a tool name as an invalid params error', async () => {
			const response = await mcpPost(
				staticKeyAdmin({ scope_mode: 'read_only' }),
				{ jsonrpc: '2.0', id: 12, method: 'tools/call', params: {} },
				STATIC_KEY_HEADER
			);

			expect(response.status).toBe(400);
			const body = await response.json();
			expect(body.error.code).toBe(-32602);
			expect(gatewayMocks.executeBuildosAgentGatewayTool).not.toHaveBeenCalled();
		});
	});

	describe('scope-based tool visibility', () => {
		it('lets the same connected MCP client discover the import action after a grant and lose it after revocation', async () => {
			const token = 'bo_at_table_import_fixture';
			const callerId = '98a70786-71ab-4a48-8d53-c654deeec550';
			const admin = new FakeDb({
				users: [{ id: 'owner', deletion_status: null }],
				external_agent_callers: [
					{ id: callerId, user_id: 'owner', status: 'trusted', policy: {} }
				],
				agent_oauth_grants: [
					{
						id: 'grant',
						status: 'active',
						scope_mode: 'read_write',
						allowed_ops: ['onto.edge.link']
					}
				],
				agent_oauth_access_tokens: [
					{
						id: 'credential',
						grant_id: 'grant',
						external_agent_caller_id: callerId,
						user_id: 'owner',
						token_hash: createHash('sha256').update(token).digest('hex'),
						resource: MCP_URL.href,
						scope: 'buildos.read buildos.write',
						expires_at: new Date(Date.now() + 3600000).toISOString()
					}
				]
			});
			const connect = (profile?: string) =>
				new BuildosRemoteMcpClient(
					{ baseUrl: MCP_URL.origin, token, profile },
					(input, init) =>
						handleBuildosMcpPost({
							admin,
							request: new Request(input, init),
							url: new URL(input)
						})
				);
			const client = connect();
			const importAction = { name: 'create_onto_table' };
			expect((await client.listTools()).tools).not.toContainEqual(
				expect.objectContaining(importAction)
			);
			// The SQL operation itself is covered against Postgres by
			// connector_table_create_permission.check.sql. Exercise both HTTP handlers here.
			admin.rpcs.set_connector_table_create_permission = (args) => {
				expect(args.p_caller_id).toBe(callerId);
				expect(args.p_user_id).toBe('owner');
				admin.table('agent_oauth_grants')[0]!.allowed_ops = args.p_enabled
					? ['onto.edge.link', 'onto.table.create']
					: ['onto.edge.link'];
				return { data: 'saved', error: null };
			};
			const setPermission = async (enabled: boolean) => {
				const spy = vi
					.spyOn(adminClient, 'createAdminSupabaseClient')
					.mockReturnValue(admin as never);
				try {
					const response = await patchCaller({
						locals: { safeGetSession: async () => ({ user: { id: 'owner' } }) },
						request: new Request(MCP_URL.origin + '/api/agent-call/callers', {
							method: 'PATCH',
							headers: { 'Content-Type': 'application/json' },
							body: JSON.stringify({
								caller_id: callerId,
								allow_table_create: enabled
							})
						})
					} as unknown as Parameters<typeof patchCaller>[0]);
					expect(response.status).toBe(200);
					expect((await response.json()).data).toEqual({ enabled });
				} finally {
					spy.mockRestore();
				}
			};
			await setPermission(true);
			const tools = (await client.listTools()).tools;
			expect(tools).toContainEqual(
				expect.objectContaining({
					...importAction,
					title: 'Create or import a table',
					inputSchema: expect.objectContaining({
						properties: expect.objectContaining({
							csv: expect.objectContaining({ type: 'string' })
						})
					}),
					annotations: expect.objectContaining({ readOnlyHint: false })
				})
			);
			expect(tools).toContainEqual(expect.objectContaining({ name: 'link_onto_entities' }));
			expect(tools).not.toContainEqual(
				expect.objectContaining({ name: 'update_onto_table_rows' })
			);
			expect((await connect('chatgpt_data_app').listTools()).tools).toHaveLength(2);
			const credential = admin.table('agent_oauth_access_tokens')[0]!;
			credential.scope = 'buildos.read';
			expect((await client.listTools()).tools).not.toContainEqual(
				expect.objectContaining(importAction)
			);
			credential.scope = 'buildos.read buildos.write';
			await setPermission(false);
			expect((await client.listTools()).tools).not.toContainEqual(
				expect.objectContaining(importAction)
			);
		});

		it('hides the write bundle from tools/list under a read-only grant', async () => {
			const response = await mcpPost(
				staticKeyAdmin({ scope_mode: 'read_only' }),
				{ jsonrpc: '2.0', id: 20, method: 'tools/list' },
				STATIC_KEY_HEADER
			);

			expect(response.status).toBe(200);
			const body = await response.json();
			const names: string[] = body.result.tools.map((tool: { name: string }) => tool.name);

			for (const writeTool of WRITE_BUNDLE_TOOLS) {
				expect(names).not.toContain(writeTool);
			}
			// Reading someone's builder page is a read, available to read-only grants.
			expect(names).toContain('get_builder_profile');
			// Requesting approval or access creates a request someone sees, but cannot
			// edit project data.
			for (const tool of body.result.tools) {
				expect(tool.annotations.readOnlyHint).toBe(
					![
						'request_buildos_permission',
						'request_buildos_access',
						'request_project_access',
						// Tasker 168: an ask about a shared-project knowledge entry.
						'request_knowledge_access',
						// Posts a status line people see on the project.
						'report_agent_status'
					].includes(tool.name)
				);
			}
		});

		it('exposes the default write bundle under a read-write grant', async () => {
			const response = await mcpPost(
				staticKeyAdmin({ scope_mode: 'read_write' }),
				{ jsonrpc: '2.0', id: 21, method: 'tools/list' },
				STATIC_KEY_HEADER
			);

			expect(response.status).toBe(200);
			const body = await response.json();
			const names: string[] = body.result.tools.map((tool: { name: string }) => tool.name);

			for (const writeTool of WRITE_BUNDLE_TOOLS) {
				expect(names).toContain(writeTool);
			}
		});

		it('lists the knowledge graph tools by scope, saves marked as non-destructive writes', async () => {
			const list = async (scope_mode: 'read_only' | 'read_write') => {
				const response = await mcpPost(
					staticKeyAdmin({ scope_mode }),
					{ jsonrpc: '2.0', id: 22, method: 'tools/list' },
					STATIC_KEY_HEADER
				);
				const body = await response.json();
				return new Map<string, any>(
					body.result.tools.map((tool: { name: string }) => [tool.name, tool])
				);
			};
			const reads = ['search_knowledge', 'get_knowledge_entity', 'query_knowledge'];
			const writes = ['record_knowledge'];

			const readOnly = await list('read_only');
			for (const name of reads)
				expect(readOnly.get(name)?.annotations.readOnlyHint).toBe(true);
			for (const name of writes) expect(readOnly.has(name)).toBe(false);

			const readWrite = await list('read_write');
			// Paid research is user-only: never listed to a connected tool.
			expect(readWrite.has('enrich_knowledge')).toBe(false);
			for (const name of writes) {
				expect(readWrite.get(name)?.annotations).toMatchObject({
					readOnlyHint: false,
					destructiveHint: false
				});
			}
			// The graph is the user's own: no project-scope notice, no project argument.
			expect(readWrite.get('search_knowledge')?.description).not.toMatch(/project/i);
			expect(readWrite.get('record_knowledge')?.inputSchema.properties).not.toHaveProperty(
				'project_id'
			);
		});

		it('lists the shared-project knowledge tools to read-only grants, the ask as a non-read', async () => {
			const response = await mcpPost(
				staticKeyAdmin({ scope_mode: 'read_only' }),
				{ jsonrpc: '2.0', id: 23, method: 'tools/list' },
				STATIC_KEY_HEADER
			);
			const body = await response.json();
			const tools = new Map<string, any>(
				body.result.tools.map((tool: { name: string }) => [tool.name, tool])
			);
			expect(tools.get('get_project_knowledge_lens')?.annotations.readOnlyHint).toBe(true);
			expect(tools.get('get_project_knowledge_lens')?.description).toMatch(/shared_by/);
			// Asking needs only read scope, like request_project_access, but is not read-only.
			const ask = tools.get('request_knowledge_access');
			expect(ask?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
			expect(ask?.securitySchemes?.[0]?.scopes).toEqual(['buildos.read']);
			expect(ask?.inputSchema.required).toEqual(['entity_id', 'project_id']);
		});
	});

	describe('JSON-RPC protocol errors', () => {
		it('returns -32700 on an unparseable JSON body', async () => {
			const response = await mcpPost({}, '{ not valid json');

			expect(response.status).toBe(400);
			const body = await response.json();
			expect(body.error.code).toBe(-32700);
		});

		it('rejects JSON-RPC batch requests with -32600', async () => {
			const response = await mcpPost({}, [{ jsonrpc: '2.0', id: 1, method: 'tools/list' }]);

			expect(response.status).toBe(400);
			const body = await response.json();
			expect(body.error.code).toBe(-32600);
		});

		it('rejects a request with no method with -32600', async () => {
			const response = await mcpPost({}, { jsonrpc: '2.0', id: 1 });

			expect(response.status).toBe(400);
			const body = await response.json();
			expect(body.error.code).toBe(-32600);
		});

		it('returns -32601 for an authenticated unknown method', async () => {
			const response = await mcpPost(
				staticKeyAdmin({ scope_mode: 'read_only' }),
				{ jsonrpc: '2.0', id: 14, method: 'buildos/not_a_real_method' },
				STATIC_KEY_HEADER
			);

			expect(response.status).toBe(400);
			const body = await response.json();
			expect(body.error.code).toBe(-32601);
		});

		it('echoes a supported requested protocolVersion on initialize', async () => {
			const response = await mcpPost(
				staticKeyAdmin({ scope_mode: 'read_only' }),
				{
					jsonrpc: '2.0',
					id: 20,
					method: 'initialize',
					params: { protocolVersion: '2025-03-26' }
				},
				STATIC_KEY_HEADER
			);

			expect(response.status).toBe(200);
			const body = await response.json();
			expect(body.result.protocolVersion).toBe('2025-03-26');
			expect(body.result.capabilities.resources).toEqual({ listChanged: false });
		});

		it('falls back to the server protocolVersion when the requested one is unsupported', async () => {
			const response = await mcpPost(
				staticKeyAdmin({ scope_mode: 'read_only' }),
				{
					jsonrpc: '2.0',
					id: 21,
					method: 'initialize',
					params: { protocolVersion: '1999-01-01' }
				},
				STATIC_KEY_HEADER
			);

			expect(response.status).toBe(200);
			const body = await response.json();
			expect(body.result.protocolVersion).toBe('2025-11-25');
		});

		it('answers ping with an empty result', async () => {
			const response = await mcpPost(
				staticKeyAdmin({ scope_mode: 'read_only' }),
				{ jsonrpc: '2.0', id: 22, method: 'ping' },
				STATIC_KEY_HEADER
			);

			expect(response.status).toBe(200);
			const body = await response.json();
			expect(body.result).toEqual({});
		});

		it('answers resources/templates/list with an empty list', async () => {
			const response = await mcpPost(
				staticKeyAdmin({ scope_mode: 'read_only' }),
				{ jsonrpc: '2.0', id: 23, method: 'resources/templates/list' },
				STATIC_KEY_HEADER
			);

			expect(response.status).toBe(200);
			const body = await response.json();
			expect(body.result.resourceTemplates).toEqual([]);
		});

		it('rejects an invalid tools/list cursor with -32602', async () => {
			const response = await mcpPost(
				staticKeyAdmin({ scope_mode: 'read_only' }),
				{
					jsonrpc: '2.0',
					id: 24,
					method: 'tools/list',
					params: { cursor: '!!!not-base64!!!' }
				},
				STATIC_KEY_HEADER
			);

			expect(response.status).toBe(400);
			const body = await response.json();
			expect(body.error.code).toBe(-32602);
		});

		it('accepts notifications/initialized with 202 and an empty body before auth', async () => {
			const response = await mcpPost(
				{},
				{ jsonrpc: '2.0', method: 'notifications/initialized' }
			);

			expect(response.status).toBe(202);
			expect(await response.text()).toBe('');
			expect(gatewayMocks.executeBuildosAgentGatewayTool).not.toHaveBeenCalled();
		});
	});

	describe('transport hardening', () => {
		it('echoes an allowed browser Origin and exposes MCP headers', async () => {
			const response = await mcpPost(
				staticKeyAdmin({ scope_mode: 'read_only' }),
				{ jsonrpc: '2.0', id: 30, method: 'tools/list' },
				{ ...STATIC_KEY_HEADER, Origin: 'https://app.build-os.com' }
			);

			expect(response.status).toBe(200);
			expect(response.headers.get('Access-Control-Allow-Origin')).toBe(
				'https://app.build-os.com'
			);
			expect(response.headers.get('Access-Control-Expose-Headers')).toContain(
				'WWW-Authenticate'
			);
			expect(response.headers.get('Vary')).toBe('Origin');
		});

		it('rejects a disallowed browser Origin with 403 and no ACAO header', async () => {
			const response = await mcpPost(
				staticKeyAdmin({ scope_mode: 'read_only' }),
				{ jsonrpc: '2.0', id: 31, method: 'tools/list' },
				{ ...STATIC_KEY_HEADER, Origin: 'https://evil.example.com' }
			);

			expect(response.status).toBe(403);
			expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
			const body = await response.json();
			expect(body.error.code).toBe(-32600);
			// The attacker never reaches the auth/gateway layer.
			expect(gatewayMocks.executeBuildosAgentGatewayTool).not.toHaveBeenCalled();
		});

		it('rejects a non-JSON Content-Type with 415', async () => {
			const response = await mcpPost(
				{},
				{ jsonrpc: '2.0', id: 32, method: 'tools/list' },
				{ 'Content-Type': 'text/plain' }
			);

			expect(response.status).toBe(415);
		});

		it('rejects an Accept header that excludes json and event-stream with 406', async () => {
			const response = await mcpPost(
				{},
				{ jsonrpc: '2.0', id: 33, method: 'tools/list' },
				{ Accept: 'text/plain' }
			);

			expect(response.status).toBe(406);
		});

		it('rejects an unsupported MCP-Protocol-Version with 400', async () => {
			const response = await mcpPost(
				{},
				{ jsonrpc: '2.0', id: 34, method: 'tools/list' },
				{ 'MCP-Protocol-Version': '1999-01-01' }
			);

			expect(response.status).toBe(400);
			const body = await response.json();
			expect(body.error.code).toBe(-32600);
		});

		it.each(['2025-11-25', '2024-10-07'])(
			'accepts supported MCP-Protocol-Version %s',
			async (protocolVersion) => {
				const response = await mcpPost(
					staticKeyAdmin({ scope_mode: 'read_only' }),
					{ jsonrpc: '2.0', id: 35, method: 'tools/list' },
					{ ...STATIC_KEY_HEADER, 'MCP-Protocol-Version': protocolVersion }
				);

				expect(response.status).toBe(200);
			}
		);
	});

	describe('tool profiles', () => {
		const DISCOVERY_TOOLS = ['skill_load', 'tool_search', 'tool_schema'];

		it('hides discovery tools in the default (general) profile', async () => {
			const response = await mcpPost(
				staticKeyAdmin({ scope_mode: 'read_only' }),
				{ jsonrpc: '2.0', id: 40, method: 'tools/list' },
				STATIC_KEY_HEADER
			);

			const names: string[] = (await response.json()).result.tools.map(
				(tool: { name: string }) => tool.name
			);
			for (const discovery of DISCOVERY_TOOLS) {
				expect(names).not.toContain(discovery);
			}
			expect(names.length).toBeGreaterThan(0);
		});

		it('exposes discovery tools in the local_admin profile', async () => {
			const response = await mcpPostProfile(
				staticKeyAdmin({ scope_mode: 'read_only' }),
				{ jsonrpc: '2.0', id: 41, method: 'tools/list' },
				'local_admin',
				STATIC_KEY_HEADER
			);

			const names: string[] = (await response.json()).result.tools.map(
				(tool: { name: string }) => tool.name
			);
			for (const discovery of DISCOVERY_TOOLS) {
				expect(names).toContain(discovery);
			}
		});

		it('exposes only search and fetch in the chatgpt_data_app profile', async () => {
			const response = await mcpPostProfile(
				staticKeyAdmin({ scope_mode: 'read_write' }),
				{ jsonrpc: '2.0', id: 42, method: 'tools/list' },
				'chatgpt_data_app',
				STATIC_KEY_HEADER
			);

			const names: string[] = (await response.json()).result.tools.map(
				(tool: { name: string }) => tool.name
			);
			expect(names).toEqual(['search', 'fetch']);
		});

		it.each(['initialize', 'server/discover'])(
			'%s gives the data app instructions for its available tools',
			async (method) => {
				const modern = method === 'server/discover';
				const response = await mcpPostProfile(
					staticKeyAdmin({ scope_mode: 'read_write' }),
					{
						jsonrpc: '2.0',
						id: 1,
						method,
						params: modern ? { _meta: MODERN_MCP_META } : {}
					},
					'chatgpt_data_app',
					modern
						? {
								...STATIC_KEY_HEADER,
								'Mcp-Method': method,
								'MCP-Protocol-Version': MODERN_MCP_PROTOCOL_VERSION
							}
						: STATIC_KEY_HEADER
				);
				const { instructions } = (await response.json()).result;
				expect(instructions).toContain('fetch');
				expect(instructions).not.toContain('get_buildos_permissions');
			}
		);

		it('search transforms gateway results into the ChatGPT result shape', async () => {
			gatewayMocks.executeBuildosAgentGatewayTool.mockResolvedValue({
				op: 'onto.search',
				ok: true,
				result: {
					query: 'roadmap',
					results: [
						{
							type: 'task',
							id: 't1',
							title: 'Roadmap task',
							snippet: 'do the thing',
							project_id: 'p1'
						}
					]
				}
			});

			const response = await mcpPostProfile(
				staticKeyAdmin({ scope_mode: 'read_only' }),
				{
					jsonrpc: '2.0',
					id: 43,
					method: 'tools/call',
					params: { name: 'search', arguments: { query: 'roadmap' } }
				},
				'chatgpt_data_app',
				STATIC_KEY_HEADER
			);

			const body = await response.json();
			expect(body.result.structuredContent.results).toEqual([
				{
					id: 'task:t1',
					title: 'Roadmap task',
					url: 'https://build-os.com/projects/p1',
					text: 'do the thing'
				}
			]);
			const callArgs = requireTestValue(
				gatewayMocks.executeBuildosAgentGatewayTool.mock.calls[0]
			)[0];
			expect(callArgs.scope.mode).toBe('read_only');
		});

		it('fetch normalizes a gateway get result by composite id', async () => {
			gatewayMocks.executeBuildosAgentGatewayTool.mockResolvedValue({
				op: 'onto.task.get',
				ok: true,
				result: {
					task: {
						id: 't1',
						project_id: 'p1',
						title: 'Roadmap task',
						description: 'full body',
						state_key: 'todo',
						type_key: 'task.default',
						updated_at: '2026-06-12T00:00:00Z'
					}
				}
			});

			const response = await mcpPostProfile(
				staticKeyAdmin({ scope_mode: 'read_only' }),
				{
					jsonrpc: '2.0',
					id: 44,
					method: 'tools/call',
					params: { name: 'fetch', arguments: { id: 'task:t1' } }
				},
				'chatgpt_data_app',
				STATIC_KEY_HEADER
			);

			const body = await response.json();
			expect(body.result.structuredContent).toMatchObject({
				id: 'task:t1',
				title: 'Roadmap task',
				text: 'full body',
				url: 'https://build-os.com/projects/p1',
				metadata: { type: 'task', project_id: 'p1', state_key: 'todo' }
			});
			const callArgs = requireTestValue(
				gatewayMocks.executeBuildosAgentGatewayTool.mock.calls[0]
			)[0];
			expect(callArgs.arguments).toEqual({ task_id: 't1' });
		});

		it('verifies a project link through fetch even when the project has no searchable records', async () => {
			const id = '10000000-0000-4000-8000-000000000001';
			gatewayMocks.executeBuildosAgentGatewayTool.mockResolvedValue({
				op: 'onto.project.get',
				ok: true,
				result: { project: { id, name: 'Empty project' } }
			});
			const response = await mcpPostProfile(
				staticKeyAdmin({ scope_mode: 'read_only' }),
				{
					jsonrpc: '2.0',
					id: 44,
					method: 'tools/call',
					params: { name: 'fetch', arguments: { id: 'project:' + id } }
				},
				'chatgpt_data_app',
				STATIC_KEY_HEADER
			);
			expect((await response.json()).result.structuredContent).toMatchObject({
				title: 'Empty project',
				url: 'https://build-os.com/projects/' + id
			});
			expect(gatewayMocks.executeBuildosAgentGatewayTool).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					arguments: { project_id: id },
					scope: expect.objectContaining({ mode: 'read_only' })
				})
			);
		});

		it('rejects a malformed fetch id without calling the gateway', async () => {
			const response = await mcpPostProfile(
				staticKeyAdmin({ scope_mode: 'read_only' }),
				{
					jsonrpc: '2.0',
					id: 45,
					method: 'tools/call',
					params: { name: 'fetch', arguments: { id: 'not-a-valid-id' } }
				},
				'chatgpt_data_app',
				STATIC_KEY_HEADER
			);

			const body = await response.json();
			expect(body.result.isError).toBe(true);
			expect(body.result.structuredContent.error.code).toBe('VALIDATION_ERROR');
			expect(gatewayMocks.executeBuildosAgentGatewayTool).not.toHaveBeenCalled();
		});

		it('denies non-search/fetch tools in the data profile even with a write grant', async () => {
			const response = await mcpPostProfile(
				staticKeyAdmin({ scope_mode: 'read_write' }),
				{
					jsonrpc: '2.0',
					id: 46,
					method: 'tools/call',
					params: {
						name: 'create_onto_task',
						arguments: { project_id: 'p1', title: 'x' }
					}
				},
				'chatgpt_data_app',
				STATIC_KEY_HEADER
			);

			const body = await response.json();
			expect(body.result.isError).toBe(true);
			expect(body.result.structuredContent.error.code).toBe('FORBIDDEN');
			expect(gatewayMocks.executeBuildosAgentGatewayTool).not.toHaveBeenCalled();
		});
	});
});

describe('MCP spec compliance fixes', () => {
	it('lists no project resources when the resolver returns no project list', async () => {
		const response = await mcpPost(
			staticKeyAdmin({ scope_mode: 'read_only' }),
			{ jsonrpc: '2.0', id: 1, method: 'resources/list' },
			STATIC_KEY_HEADER
		);
		expect((await response.json()).result.resources).toEqual([]);
	});
	beforeEach(() => {
		gatewayMocks.executeBuildosAgentGatewayTool.mockReset();
		sessionMocks.createMcpCallSession.mockReset();
		sessionMocks.createMcpCallSession.mockResolvedValue('session-test');
	});

	it('accepts any client notification (no id) with 202 and no body', async () => {
		for (const method of ['notifications/cancelled', 'notifications/progress']) {
			const response = await mcpPost(missAdmin(), { jsonrpc: '2.0', method });
			expect(response.status).toBe(202);
			expect(await response.text()).toBe('');
		}
		expect(gatewayMocks.executeBuildosAgentGatewayTool).not.toHaveBeenCalled();
	});

	it('still treats a notifications-named request WITH an id as a normal request', async () => {
		const response = await mcpPost(missAdmin(), {
			jsonrpc: '2.0',
			id: 7,
			method: 'notifications/cancelled'
		});
		// Authenticated dispatch path → this stub has no credentials → 401 challenge.
		expect(response.status).toBe(401);
	});

	it('maps a legacy resources/read miss to -32602 with the requested URI', async () => {
		gatewayMocks.executeBuildosAgentGatewayTool.mockResolvedValue({
			ok: false,
			error: { code: 'NOT_FOUND', message: 'Document not found' }
		});
		const admin = staticKeyAdmin({
			scope_mode: 'read_only',
			allowed_ops: null,
			allowed_project_ids: null
		});
		const response = await mcpPost(
			admin,
			{
				jsonrpc: '2.0',
				id: 3,
				method: 'resources/read',
				params: { uri: 'buildos://document/11111111-1111-1111-1111-111111111111' }
			},
			STATIC_KEY_HEADER
		);
		expect(response.status).toBe(404);
		const payload = await response.json();
		expect(payload.error.code).toBe(-32602);
		expect(payload.error.data.uri).toBe(
			'buildos://document/11111111-1111-1111-1111-111111111111'
		);
	});

	it('reads project orientation through the same scoped fetch used by resources', async () => {
		gatewayMocks.executeBuildosAgentGatewayTool.mockResolvedValue({
			op: 'onto.project.get',
			ok: true,
			result: {
				project: { id: 'p1', name: 'Launch', description: 'Ship the pilot.' },
				start_here: { content: 'Start with the field notes.' }
			}
		});
		const uri = 'buildos://project/p1';
		const response = await mcpPost(
			staticKeyAdmin({ scope_mode: 'read_only' }),
			{ jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri } },
			STATIC_KEY_HEADER
		);
		const payload = await response.json();
		expect(payload.result.contents).toEqual([
			{
				uri,
				mimeType: 'text/markdown',
				text: 'Start with the field notes.\n\n---\n\nShip the pilot.'
			}
		]);
	});

	it('sanitizes unexpected legacy dispatcher failures as internal errors', async () => {
		gatewayMocks.executeBuildosAgentGatewayTool.mockRejectedValue(
			new Error('sensitive database failure')
		);
		const response = await mcpPost(
			staticKeyAdmin({ scope_mode: 'read_only' }),
			{
				jsonrpc: '2.0',
				id: 31,
				method: 'tools/call',
				params: { name: 'list_onto_projects', arguments: {} }
			},
			STATIC_KEY_HEADER
		);

		expect(response.status).toBe(500);
		const payload = await response.json();
		expect(payload.error).toEqual({
			code: -32603,
			message: 'BuildOS MCP request failed'
		});
	});

	it('blocks discovery tools at call time in the general profile', async () => {
		const admin = staticKeyAdmin({
			scope_mode: 'read_write',
			allowed_ops: null,
			allowed_project_ids: null
		});
		const response = await mcpPost(
			admin,
			{
				jsonrpc: '2.0',
				id: 4,
				method: 'tools/call',
				params: { name: 'tool_search', arguments: { query: 'tasks' } }
			},
			STATIC_KEY_HEADER
		);
		expect(response.status).toBe(200);
		const payload = await response.json();
		expect(payload.result.isError).toBe(true);
		expect(payload.result.structuredContent.error.code).toBe('FORBIDDEN');
		expect(gatewayMocks.executeBuildosAgentGatewayTool).not.toHaveBeenCalled();
	});

	it('still allows discovery tools at call time in the local_admin profile', async () => {
		gatewayMocks.executeBuildosAgentGatewayTool.mockResolvedValue({ ok: true, tools: [] });
		const admin = staticKeyAdmin({
			scope_mode: 'read_write',
			allowed_ops: null,
			allowed_project_ids: null
		});
		const response = await mcpPostProfile(
			admin,
			{
				jsonrpc: '2.0',
				id: 5,
				method: 'tools/call',
				params: { name: 'tool_search', arguments: { query: 'tasks' } }
			},
			'local_admin',
			STATIC_KEY_HEADER
		);
		expect(response.status).toBe(200);
		const payload = await response.json();
		expect(payload.result.isError).toBeUndefined();
		expect(gatewayMocks.executeBuildosAgentGatewayTool).toHaveBeenCalledTimes(1);
	});
});

describe('MCP 2026-07-28 compatibility', () => {
	beforeEach(() => {
		gatewayMocks.executeBuildosAgentGatewayTool.mockReset();
		sessionMocks.createMcpCallSession.mockReset();
		sessionMocks.createMcpCallSession.mockResolvedValue('session-test');
	});

	it('discovers the modern server without an initialize session', async () => {
		const response = await modernMcpPost(
			staticKeyAdmin({ scope_mode: 'read_only' }),
			'server/discover'
		);

		expect(response.status).toBe(200);
		expect(response.headers.get('Cache-Control')).toBe('no-store');
		const payload = await response.json();
		expect(payload.result.resultType).toBe('complete');
		expect(payload.result.supportedVersions).toContain(MODERN_MCP_PROTOCOL_VERSION);
		expect(payload.result.ttlMs).toBe(300_000);
		expect(payload.result.cacheScope).toBe('private');
		expect(payload.result._meta['io.modelcontextprotocol/serverInfo']).toMatchObject({
			name: 'buildos'
		});
	});

	it('lists tools with modern result metadata and a short private cache hint', async () => {
		const response = await modernMcpPost(
			staticKeyAdmin({ scope_mode: 'read_only' }),
			'tools/list'
		);

		expect(response.status).toBe(200);
		const payload = await response.json();
		expect(payload.result.resultType).toBe('complete');
		expect(payload.result.ttlMs).toBe(60_000);
		expect(payload.result.cacheScope).toBe('private');
		expect(payload.result.tools.length).toBeGreaterThan(0);
		expect(payload.result._meta['io.modelcontextprotocol/serverInfo']).toMatchObject({
			name: 'buildos'
		});
	});

	it('projects tool results onto the modern complete-result wire shape', async () => {
		const result = { ok: true, projects: [{ id: 'p1', name: 'Demo' }] };
		gatewayMocks.executeBuildosAgentGatewayTool.mockResolvedValue(result);
		const response = await modernMcpPost(
			staticKeyAdmin({ scope_mode: 'read_only' }),
			'tools/call',
			{ name: 'list_onto_projects', arguments: { limit: 1 } },
			{ 'Mcp-Name': 'list_onto_projects' }
		);

		expect(response.status).toBe(200);
		const payload = await response.json();
		expect(payload.result.resultType).toBe('complete');
		expect(payload.result.structuredContent).toEqual(result);
		expect(payload.result.content).toContainEqual({
			type: 'text',
			text: JSON.stringify(result, null, 2)
		});
	});

	it('requires the Mcp-Method transport binding header', async () => {
		const response = await modernMcpPost(
			staticKeyAdmin({ scope_mode: 'read_only' }),
			'tools/list',
			{},
			{ 'Mcp-Method': '' }
		);

		expect(response.status).toBe(400);
		const payload = await response.json();
		expect(payload.error.code).toBe(-32020);
	});

	it('returns the modern invalid-params resource error with the requested URI', async () => {
		gatewayMocks.executeBuildosAgentGatewayTool.mockResolvedValue({
			ok: false,
			error: { code: 'NOT_FOUND', message: 'Document not found' }
		});
		const uri = 'buildos://document/11111111-1111-1111-1111-111111111111';
		const response = await modernMcpPost(
			staticKeyAdmin({ scope_mode: 'read_only' }),
			'resources/read',
			{ uri },
			{ 'Mcp-Name': uri }
		);

		expect(response.status).toBe(200);
		const payload = await response.json();
		expect(payload.error.code).toBe(-32602);
		expect(payload.error.data.uri).toBe(uri);
	});

	it('sanitizes unexpected modern dispatcher failures as internal errors', async () => {
		gatewayMocks.executeBuildosAgentGatewayTool.mockRejectedValue(
			new Error('sensitive database failure')
		);
		const response = await modernMcpPost(
			staticKeyAdmin({ scope_mode: 'read_only' }),
			'tools/call',
			{ name: 'list_onto_projects', arguments: {} },
			{ 'Mcp-Name': 'list_onto_projects' }
		);

		expect(response.status).toBe(200);
		const payload = await response.json();
		expect(payload.error).toEqual({
			code: -32603,
			message: 'BuildOS MCP request failed'
		});
	});

	it('preserves the OAuth challenge for unauthenticated modern requests', async () => {
		const response = await modernMcpPost(
			missAdmin(),
			'server/discover',
			{},
			{
				Authorization: ''
			}
		);

		expect(response.status).toBe(401);
		expect(response.headers.get('WWW-Authenticate')).toContain(
			'https://build-os.com/.well-known/oauth-protected-resource/mcp/buildos'
		);
		const payload = await response.json();
		expect(payload.error.code).toBe(-32001);
	});
});

describe('isAllowedMcpOrigin', () => {
	const server = 'https://build-os.com';

	it('allows an absent Origin (server-side cloud caller)', () => {
		expect(isAllowedMcpOrigin(null, server)).toBe(true);
	});

	it('allows build-os.com and its subdomains over https', () => {
		expect(isAllowedMcpOrigin('https://build-os.com', server)).toBe(true);
		expect(isAllowedMcpOrigin('https://app.build-os.com', server)).toBe(true);
		expect(isAllowedMcpOrigin('https://claude.ai', server)).toBe(false);
	});

	it('rejects look-alike hosts and non-https origins', () => {
		expect(isAllowedMcpOrigin('https://build-os.com.evil.com', server)).toBe(false);
		expect(isAllowedMcpOrigin('https://evilbuild-os.com', server)).toBe(false);
		expect(isAllowedMcpOrigin('http://build-os.com', server)).toBe(false);
	});

	it('allows localhost browser clients only when the server runs on loopback', () => {
		expect(isAllowedMcpOrigin('http://localhost:6274', 'http://localhost:5173')).toBe(true);
		expect(isAllowedMcpOrigin('http://localhost:6274', server)).toBe(false);
	});
});

describe('permission credential step-up adapters', () => {
	it.each(['legacy', 'modern'])(
		'returns HTTP insufficient_scope for %s tools/call',
		async (protocol) => {
			gatewayMocks.executeBuildosAgentGatewayTool.mockResolvedValue({
				ok: false,
				error: { code: 'INSUFFICIENT_SCOPE', message: 'Reconnect' }
			});
			sessionMocks.createMcpCallSession.mockResolvedValue('call');
			const response =
				protocol === 'modern'
					? await modernMcpPost(
							staticKeyAdmin({ scope_mode: 'read_only' }),
							'tools/call',
							{ name: 'authorize_buildos_writes', arguments: {} },
							{ ...STATIC_KEY_HEADER, 'Mcp-Name': 'authorize_buildos_writes' }
						)
					: await mcpPost(
							staticKeyAdmin({ scope_mode: 'read_only' }),
							{
								jsonrpc: '2.0',
								id: 1,
								method: 'tools/call',
								params: { name: 'authorize_buildos_writes', arguments: {} }
							},
							STATIC_KEY_HEADER
						);
			expect(response.status).toBe(403);
			expect(response.headers.get('WWW-Authenticate')).toContain(
				'error="insufficient_scope"'
			);
		}
	);
});

describe('inline consent for walls the person can clear (tasker 140)', () => {
	const refusal = (accessNeeded: Record<string, unknown>) => ({
		content: [{ type: 'text' as const, text: '{}' }],
		isError: true,
		structuredContent: {
			ok: false,
			error: { code: 'FORBIDDEN', message: 'No', details: { access_needed: accessNeeded } }
		}
	});
	const youWall = {
		who_can_fix: 'you',
		say_to_user: "That project isn't connected to me yet.",
		next: { open_url: 'https://build-os.com/profile/agent-keys/c1/grant?project=p1' }
	};
	const urlCapable = {
		envelope: { 'io.modelcontextprotocol/clientCapabilities': { elicitation: { url: {} } } }
	};

	it('asks the client to open the consent page when it declared URL elicitation', () => {
		const result = accessConsentInputRequired(refusal(youWall) as never, urlCapable);
		expect(JSON.stringify(result)).toContain(youWall.next.open_url);
		expect(JSON.stringify(result)).toContain('buildos_access');
	});

	it('keeps the plain refusal for clients without it, owner walls, and retries', () => {
		expect(accessConsentInputRequired(refusal(youWall) as never, {})).toBeNull();
		expect(
			accessConsentInputRequired(refusal(youWall) as never, {
				envelope: {
					'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {} } }
				}
			})
		).toBeNull();
		expect(
			accessConsentInputRequired(
				refusal({
					...youWall,
					who_can_fix: 'owner',
					next: { tool: 'request_project_access' }
				}) as never,
				urlCapable
			)
		).toBeNull();
		expect(
			accessConsentInputRequired(refusal(youWall) as never, {
				...urlCapable,
				inputResponses: { buildos_access: { action: 'accept' } }
			})
		).toBeNull();
	});
});

describe('inline consent over the wire (tasker 140)', () => {
	const openUrl = 'https://build-os.com/profile/agent-keys/c1/grant?project=p1';
	const refusal = {
		ok: false,
		error: {
			code: 'FORBIDDEN',
			message: 'Not granted',
			details: {
				access_needed: {
					wall: 'project_not_granted',
					who_can_fix: 'you',
					say_to_user: "That project isn't connected to me yet.",
					next: { open_url: openUrl }
				}
			}
		}
	};

	beforeEach(() => {
		gatewayMocks.executeBuildosAgentGatewayTool.mockResolvedValue(refusal);
	});

	it('a 2026-07-28 client that declared URL elicitation gets the consent page', async () => {
		const response = await mcpPost(
			staticKeyAdmin({ scope_mode: 'read_only' }),
			{
				jsonrpc: '2.0',
				id: 140,
				method: 'tools/call',
				params: {
					name: 'get_onto_project_details',
					arguments: { project_id: 'p1' },
					_meta: {
						...MODERN_MCP_META,
						'io.modelcontextprotocol/clientCapabilities': { elicitation: { url: {} } }
					}
				}
			},
			{
				...STATIC_KEY_HEADER,
				'MCP-Protocol-Version': MODERN_MCP_PROTOCOL_VERSION,
				'Mcp-Method': 'tools/call',
				'Mcp-Name': 'get_onto_project_details'
			}
		);
		expect(response.status).toBe(200);
		const payload = await response.json();
		expect(payload.error).toBeUndefined();
		expect(JSON.stringify(payload.result)).toContain(openUrl);
		expect(payload.result.isError).toBeUndefined();
	});

	it('a client without it gets the ordinary refusal with the link', async () => {
		const response = await modernMcpPost(
			staticKeyAdmin({ scope_mode: 'read_only' }),
			'tools/call',
			{ name: 'get_onto_project_details', arguments: { project_id: 'p1' } },
			{ 'Mcp-Name': 'get_onto_project_details' }
		);
		const payload = await response.json();
		expect(payload.result.isError).toBe(true);
		expect(payload.result.structuredContent.error.details.access_needed.next.open_url).toBe(
			openUrl
		);
	});
});
