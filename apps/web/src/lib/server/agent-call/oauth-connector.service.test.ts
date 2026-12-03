// apps/web/src/lib/server/agent-call/oauth-connector.service.test.ts
import { createHash } from 'crypto';
import { describe, expect, it, vi } from 'vitest';
import { FakeDb } from './cross-user-isolation.test-helpers';
import {
	authenticateOAuthMcpRequest,
	approveOAuthAuthorization,
	resolveOAuthClient,
	loadOAuthAuthorizationRequest,
	BUILDOS_MCP_RESOURCE_SCOPES,
	BUILDOS_OAUTH_READ_WRITE_OPS,
	buildOAuthRedirect,
	isOAuthRedirectUriAllowed,
	mcpResourceUrl,
	normalizeOAuthResource,
	OAuthConnectorError,
	parseOAuthScopes,
	protectedResourceMetadataUrl,
	registerDynamicOAuthClient,
	revokeOAuthToken,
	scopesForOAuthApproval,
	scopeString
} from './oauth-connector.service';

describe('OAuth connector helpers', () => {
	it('advertises write and offline_access on the MCP resource so clients can request a refresh token', () => {
		// Clients request exactly the advertised set and consent can only narrow it:
		// without offline_access here no refresh token is ever issued (hourly re-auth).
		expect(BUILDOS_MCP_RESOURCE_SCOPES).toEqual([
			'buildos.read',
			'buildos.write',
			'offline_access'
		]);
	});

	it('defaults OAuth requests to read-only access with refresh support', () => {
		expect(parseOAuthScopes(null)).toEqual(['buildos.read', 'offline_access']);
	});

	it('normalizes scope strings in BuildOS order', () => {
		const scopes = parseOAuthScopes('offline_access buildos.write buildos.read');

		expect(scopeString(scopes)).toBe('buildos.read buildos.write offline_access');
	});

	it('grants project create and update in the OAuth read/write bundle', () => {
		expect(BUILDOS_OAUTH_READ_WRITE_OPS).toEqual(
			expect.arrayContaining(['onto.project.create', 'onto.project.update'])
		);
	});

	it('rejects unsupported OAuth scopes', () => {
		expect(() => parseOAuthScopes('buildos.delete')).toThrow(OAuthConnectorError);
	});

	it('never adds write access when the client did not request it', () => {
		expect(scopesForOAuthApproval(['buildos.read', 'offline_access'], 'read_write')).toEqual([
			'buildos.read',
			'offline_access'
		]);
	});

	it('removes requested write access when the user approves read-only access', () => {
		expect(
			scopesForOAuthApproval(['buildos.read', 'buildos.write', 'offline_access'], 'read_only')
		).toEqual(['buildos.read', 'offline_access']);
	});

	it('builds canonical MCP resource metadata URLs', () => {
		expect(mcpResourceUrl('https://build-os.com')).toBe('https://build-os.com/mcp/buildos');
		expect(protectedResourceMetadataUrl('https://build-os.com')).toBe(
			'https://build-os.com/.well-known/oauth-protected-resource/mcp/buildos'
		);
	});

	it('binds OAuth authorization responses to the BuildOS issuer', () => {
		const redirect = buildOAuthRedirect({
			redirectUri: 'http://localhost:58233/callback',
			issuer: 'https://build-os.com',
			code: 'authorization-code',
			state: 'client-state'
		});
		const url = new URL(redirect);

		expect(url.searchParams.get('iss')).toBe('https://build-os.com');
		expect(url.searchParams.get('code')).toBe('authorization-code');
		expect(url.searchParams.get('state')).toBe('client-state');
	});

	it('accepts and preserves native application_type during dynamic registration', async () => {
		let inserted: Record<string, unknown> | undefined;
		const builder = {
			insert(value: Record<string, unknown>) {
				inserted = value;
				return builder;
			},
			select: () => builder,
			single: async () => ({ data: { id: 'client-row', ...inserted }, error: null })
		};
		const admin = { from: () => builder };

		const client = await registerDynamicOAuthClient(admin, {
			application_type: 'native',
			client_name: 'Desktop MCP client',
			redirect_uris: ['http://127.0.0.1/callback']
		});

		expect(client.application_type).toBe('native');
		expect((inserted?.metadata as Record<string, unknown>).application_type).toBe('native');
	});

	it('accepts Codex terminal consent for writes with its published identity and a runtime callback port', async () => {
		const resource = 'https://build-os.com/mcp/buildos';
		const clientId = 'https://chatgpt.com/oauth/codex/client.json';
		const redirectUri = 'http://127.0.0.1:56321/callback';
		const url = new URL('/oauth/authorize', resource);
		url.search = new URLSearchParams({
			client_id: clientId,
			resource,
			redirect_uri: redirectUri,
			response_type: 'code',
			scope: 'buildos.read buildos.write offline_access',
			code_challenge: createHash('sha256').update('test-verifier').digest('base64url'),
			code_challenge_method: 'S256'
		}).toString();
		const request = await loadOAuthAuthorizationRequest(new FakeDb(), url, async () =>
			Response.json({
				client_id: clientId,
				client_name: 'Codex',
				application_type: 'native',
				redirect_uris: ['http://127.0.0.1/callback', 'http://localhost/callback'],
				token_endpoint_auth_method: 'none'
			})
		);
		expect(request).toMatchObject({
			clientId,
			redirectUri,
			resource,
			scopes: ['buildos.read', 'buildos.write', 'offline_access']
		});
	});

	it('connects the published ChatGPT identity without letting search consent replace an action grant', async () => {
		const admin = new FakeDb();
		const origin = 'https://build-os.com';
		const base = origin + '/mcp/buildos';
		const dataUrl = base + '?profile=chatgpt_data_app';
		const clientId = 'https://chatgpt.com/oauth/client.json';
		const callback = 'https://chatgpt.com/connector_platform_oauth_redirect';
		const getIdentity = vi.fn(async () =>
			Response.json({
				client_id: clientId,
				client_name: 'ChatGPT',
				redirect_uris: [callback],
				token_endpoint_auth_method: 'private_key_jwt',
				token_endpoint_auth_methods_supported: ['none', 'private_key_jwt']
			})
		);
		const authorize = async (resource: string, allowTableCreate = false) => {
			const url = new URL('/oauth/authorize', origin);
			url.search = new URLSearchParams({
				resource,
				scope: 'buildos.read buildos.write offline_access',
				client_id: clientId,
				redirect_uri: callback,
				response_type: 'code',
				code_challenge: 'test',
				code_challenge_method: 'S256'
			}).toString();
			const authorizationRequest = await loadOAuthAuthorizationRequest(
				admin,
				url,
				getIdentity
			);
			return approveOAuthAuthorization({
				admin,
				userId: 'test-member',
				authorizationRequest,
				scopeMode: 'read_write',
				allowTableCreate
			});
		};
		expect((await authorize(base)).grant.allowed_ops).not.toContain('onto.table.create');
		const actions = await authorize(base, true);
		expect(actions.grant.allowed_ops).toEqual([
			...BUILDOS_OAUTH_READ_WRITE_OPS,
			'onto.table.create'
		]);
		const reads = await authorize(dataUrl, true);
		expect(reads.grant.allowed_ops).not.toContain('onto.table.create');
		expect(getIdentity).toHaveBeenCalledTimes(1);
		expect(reads.grant).toMatchObject({
			resource: dataUrl,
			scope: 'buildos.read offline_access',
			scope_mode: 'read_only'
		});
		expect(reads.caller.id).not.toBe(actions.caller.id);
		expect(admin.table('agent_oauth_grants')).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					id: actions.grant.id,
					resource: base,
					scope_mode: 'read_write'
				}),
				expect.objectContaining({
					id: reads.grant.id,
					resource: dataUrl,
					scope_mode: 'read_only'
				})
			])
		);
	});

	it.each([
		[
			'https://chatgpt.com/oauth/cb_123/client.json',
			'https://chatgpt.com/connector/oauth/cb_123'
		],
		[
			'https://claude.ai/oauth/mcp-oauth-client-metadata',
			'https://claude.ai/api/mcp/auth_callback'
		]
	])(
		'accepts the published public identity %s and its registered callback',
		async (clientId, callback) => {
			const client = await resolveOAuthClient(new FakeDb(), clientId, async () =>
				Response.json({
					client_id: clientId,
					redirect_uris: [callback],
					token_endpoint_auth_method: 'none'
				})
			);
			expect(client).toMatchObject({
				client_id: clientId,
				redirect_uris: [callback],
				client_type: 'public'
			});
		}
	);

	it('requires a matching published public-client identity before registration', async () => {
		const clientId = 'https://chatgpt.com/oauth/client.json';
		const db = new FakeDb();
		for (const doc of [
			{ client_id: 'different', token_endpoint_auth_method: 'none' },
			{ client_id: clientId, token_endpoint_auth_method: 'private_key_jwt' }
		]) {
			expect(
				await resolveOAuthClient(db, clientId, async () => Response.json(doc))
			).toBeNull();
		}
		const fetchIdentity = vi.fn();
		expect(
			await resolveOAuthClient(db, 'https://chatgpt.com/plugins', fetchIdentity)
		).toBeNull();
		expect(fetchIdentity).not.toHaveBeenCalled();
		expect(db.table('agent_oauth_clients')).toHaveLength(0);
	});

	it('keeps the read-only ChatGPT audience distinct from the action-enabled resource', () => {
		expect(
			normalizeOAuthResource(
				'https://build-os.com/mcp/buildos?profile=chatgpt_data_app',
				'https://build-os.com'
			)
		).toBe('https://build-os.com/mcp/buildos?profile=chatgpt_data_app');
	});

	it('rejects unrecognized MCP resource profiles', () => {
		expect(() =>
			normalizeOAuthResource(
				'https://build-os.com/mcp/buildos?profile=read_write',
				'https://build-os.com'
			)
		).toThrow(OAuthConnectorError);
	});

	it('allows OAuth native-app loopback redirects to use runtime ports', () => {
		expect(
			isOAuthRedirectUriAllowed(
				['http://localhost/callback', 'http://127.0.0.1/callback'],
				'http://localhost:58233/callback'
			)
		).toBe(true);

		expect(
			isOAuthRedirectUriAllowed(
				['http://localhost/callback', 'http://127.0.0.1/callback'],
				'http://127.0.0.1:58233/callback'
			)
		).toBe(true);
	});

	it('does not let loopback redirect matching change host or path', () => {
		expect(
			isOAuthRedirectUriAllowed(
				['http://localhost/callback'],
				'http://127.0.0.1:58233/callback'
			)
		).toBe(false);

		expect(
			isOAuthRedirectUriAllowed(['http://localhost/callback'], 'http://localhost:58233/other')
		).toBe(false);
	});
});

// ---------------------------------------------------------------------------
// Token-authentication scope binding. The scope handed to the gateway must come
// from the grant the token was minted under, clamped by the token's immutable
// scope string — never from the shared caller row's policy, which is
// overwritten on every re-consent for the same client.
// ---------------------------------------------------------------------------

const RESOURCE = 'https://build-os.com/mcp/buildos';
const TOKEN = 'bo_at_test_token_value';

function sha256(value: string): string {
	return createHash('sha256').update(value).digest('hex');
}

function fakeOAuthAdmin(rows: {
	token: Record<string, unknown>;
	grant: Record<string, unknown>;
	caller: Record<string, unknown>;
	user?: Record<string, unknown> | null;
}) {
	return {
		from(table: string) {
			const data =
				table === 'agent_oauth_access_tokens'
					? rows.token
					: table === 'agent_oauth_grants'
						? rows.grant
						: table === 'users'
							? rows.user === undefined
								? { deletion_status: null }
								: rows.user
							: rows.caller;
			const builder = {
				select: () => builder,
				update: () => builder,
				eq: () => builder,
				maybeSingle: async () => ({ data, error: null }),
				// Update chains are awaited directly; make the builder thenable.
				then: (resolve: (value: { data: null; error: null }) => void) =>
					resolve({ data: null, error: null })
			};
			return builder;
		}
	};
}

function baseRows(overrides: {
	tokenScope: string;
	grant?: Record<string, unknown>;
	callerPolicy?: Record<string, unknown>;
}) {
	const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
	return {
		token: {
			id: 'token-1',
			user_id: 'user-1',
			grant_id: 'grant-1',
			external_agent_caller_id: 'caller-1',
			token_hash: sha256(TOKEN),
			resource: RESOURCE,
			scope: overrides.tokenScope,
			expires_at: future,
			revoked_at: null
		},
		grant: {
			id: 'grant-1',
			status: 'active',
			scope_mode: 'read_only',
			allowed_ops: ['onto.task.get', 'onto.task.list'],
			allowed_project_ids: ['project-a'],
			...(overrides.grant ?? {})
		},
		caller: {
			id: 'caller-1',
			user_id: 'user-1',
			status: 'trusted',
			policy: overrides.callerPolicy ?? {
				scope_mode: 'read_write',
				allowed_ops: ['onto.task.create'],
				allowed_project_ids: null
			}
		}
	};
}

function requestWithToken(): Request {
	return new Request(RESOURCE, {
		method: 'POST',
		headers: { authorization: `Bearer ${TOKEN}` }
	});
}

describe('authenticateOAuthMcpRequest scope binding', () => {
	it('allows existing base-audience tokens on search and keeps new data tokens on that surface', async () => {
		const search = RESOURCE + '?profile=chatgpt_data_app';
		const rows = baseRows({ tokenScope: 'buildos.read' });
		const admin = fakeOAuthAdmin(rows);
		const read = (resource: string) =>
			authenticateOAuthMcpRequest({ admin, request: requestWithToken(), resource });
		await expect(read(search)).resolves.toBeDefined();
		rows.token.resource = search;
		await expect(read(search)).resolves.toBeDefined();
		await expect(read(RESOURCE)).rejects.toMatchObject({ status: 401 });
	});

	it('derives scope from the grant, ignoring a broader caller policy', async () => {
		// Caller policy says read_write/unscoped (as after a later re-consent);
		// the grant this token belongs to is read-only on one project.
		const admin = fakeOAuthAdmin(baseRows({ tokenScope: 'buildos.read offline_access' }));

		const auth = await authenticateOAuthMcpRequest({
			admin,
			request: requestWithToken(),
			resource: RESOURCE
		});

		expect(auth.scope.mode).toBe('read_only');
		expect(auth.scope.allowed_ops).toEqual(['onto.task.get', 'onto.task.list']);
		expect(auth.scope.project_ids).toEqual(['project-a']);
	});

	it('never grants write mode to a token minted without buildos.write', async () => {
		// Grant later widened to read_write, but this token predates the widening.
		const admin = fakeOAuthAdmin(
			baseRows({
				tokenScope: 'buildos.read offline_access',
				grant: {
					scope_mode: 'read_write',
					allowed_ops: ['onto.task.get', 'onto.task.create'],
					allowed_project_ids: null
				}
			})
		);

		const auth = await authenticateOAuthMcpRequest({
			admin,
			request: requestWithToken(),
			resource: RESOURCE
		});

		expect(auth.scope.mode).toBe('read_only');
		expect(auth.scope.allowed_ops).toEqual(['onto.task.get']);
		expect(auth.scope.project_ids).toBeUndefined();
	});

	it('clamps a write-minted token when the grant has been narrowed to read-only', async () => {
		const admin = fakeOAuthAdmin(
			baseRows({
				tokenScope: 'buildos.read buildos.write offline_access',
				grant: {
					scope_mode: 'read_only',
					allowed_ops: ['onto.task.get', 'onto.task.create'],
					allowed_project_ids: null
				}
			})
		);

		const auth = await authenticateOAuthMcpRequest({
			admin,
			request: requestWithToken(),
			resource: RESOURCE
		});

		expect(auth.scope.mode).toBe('read_only');
		expect(auth.scope.allowed_ops).toEqual(['onto.task.get']);
	});

	it('keeps write mode when both the token and the grant allow it', async () => {
		const admin = fakeOAuthAdmin(
			baseRows({
				tokenScope: 'buildos.read buildos.write offline_access',
				grant: {
					scope_mode: 'read_write',
					allowed_ops: ['onto.task.get', 'onto.task.create'],
					allowed_project_ids: ['project-a']
				}
			})
		);

		const auth = await authenticateOAuthMcpRequest({
			admin,
			request: requestWithToken(),
			resource: RESOURCE
		});

		expect(auth.scope.mode).toBe('read_write');
		expect(auth.scope.allowed_ops).toEqual(['onto.task.get', 'onto.task.create']);
		expect(auth.scope.project_ids).toEqual(['project-a']);
	});
});

describe('authenticateOAuthMcpRequest account deletion', () => {
	it.each([
		['pending', { deletion_status: 'pending' }],
		['processing', { deletion_status: 'processing' }]
	])('rejects a live token once deletion is %s', async (_label, user) => {
		const admin = fakeOAuthAdmin({
			...baseRows({ tokenScope: 'buildos.read buildos.write offline_access' }),
			user
		});

		await expect(
			authenticateOAuthMcpRequest({ admin, request: requestWithToken(), resource: RESOURCE })
		).rejects.toMatchObject({ status: 401, code: 'invalid_token' });
	});
});

function fakeRevocationAdmin(refreshToken: Record<string, unknown>) {
	const updates: Array<{
		table: string;
		value: Record<string, unknown>;
		filters: Array<[string, unknown]>;
	}> = [];

	return {
		updates,
		from(table: string) {
			let updateValue: Record<string, unknown> | null = null;
			const filters: Array<[string, unknown]> = [];
			const builder = {
				select: () => builder,
				update: (value: Record<string, unknown>) => {
					updateValue = value;
					return builder;
				},
				eq: (column: string, value: unknown) => {
					filters.push([column, value]);
					return builder;
				},
				is: (column: string, value: unknown) => {
					filters.push([column, value]);
					return builder;
				},
				maybeSingle: async () => ({
					data:
						table === 'agent_oauth_access_tokens'
							? null
							: table === 'agent_oauth_refresh_tokens'
								? refreshToken
								: null,
					error: null
				}),
				then: (resolve: (value: { data: null; error: null }) => void) => {
					if (updateValue) updates.push({ table, value: updateValue, filters });
					resolve({ data: null, error: null });
				}
			};
			return builder;
		}
	};
}

describe('revokeOAuthToken', () => {
	it('revokes every access and refresh token belonging to the grant', async () => {
		const admin = fakeRevocationAdmin({
			id: 'refresh-1',
			grant_id: 'grant-1',
			client_id: 'client-1',
			external_agent_caller_id: 'caller-1'
		});

		await revokeOAuthToken({ admin, token: 'refresh-token' });

		expect(admin.updates).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					table: 'agent_oauth_access_tokens',
					filters: [
						['grant_id', 'grant-1'],
						['revoked_at', null]
					]
				}),
				expect.objectContaining({
					table: 'agent_oauth_refresh_tokens',
					filters: [
						['grant_id', 'grant-1'],
						['revoked_at', null]
					]
				}),
				expect.objectContaining({
					table: 'agent_oauth_grants',
					filters: [['id', 'grant-1']]
				}),
				expect.objectContaining({
					table: 'external_agent_callers',
					filters: [['id', 'caller-1']]
				})
			])
		);
	});
});
