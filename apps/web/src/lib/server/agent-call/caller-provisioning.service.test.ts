// apps/web/src/lib/server/agent-call/caller-provisioning.service.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
	AgentCallBootstrapLinkRecord,
	ExternalAgentCallerRecord,
	UserBuildosAgentRecord
} from '@buildos/shared-types';
import { BUILDOS_AGENT_READ_OPS } from '@buildos/shared-types';

const ensureUserBuildosAgentMock = vi.fn();
const ensureActorIdMock = vi.fn();
const fetchProjectSummariesMock = vi.fn();
const hashAgentCallerTokenMock = vi.fn();

vi.mock('./callee-resolution', () => ({
	ensureUserBuildosAgent: ensureUserBuildosAgentMock
}));

vi.mock('$lib/services/ontology/ontology-projects.service', () => ({
	ensureActorId: ensureActorIdMock,
	fetchProjectSummaries: fetchProjectSummariesMock
}));

vi.mock('./caller-auth', () => ({
	hashAgentCallerToken: hashAgentCallerTokenMock
}));

vi.mock('./project-access.service', () => ({
	replaceExplicitProjectPermissions: vi.fn()
}));

type State = {
	callerRows: ExternalAgentCallerRecord[];
	bootstrapRows: AgentCallBootstrapLinkRecord[];
	projectAccessRows?: Array<{ id: string; external_agent_access: 'standard' | 'restricted' }>;
	sessionRows?: Array<Record<string, unknown>>;
	executionRows?: Array<Record<string, unknown>>;
	securityEventRows?: Array<Record<string, unknown>>;
};

class ExternalAgentCallersQueryBuilderMock {
	private action: 'select' | 'upsert' | 'update' | null = null;
	private filters = new Map<string, unknown>();
	private upsertPayload: Record<string, unknown> | null = null;
	private updatePayload: Record<string, unknown> | null = null;

	constructor(private readonly state: State) {}

	select() {
		if (!this.action) {
			this.action = 'select';
		}

		return this;
	}

	upsert(payload: Record<string, unknown>) {
		this.action = 'upsert';
		this.upsertPayload = payload;
		return this;
	}

	update(payload: Record<string, unknown>) {
		this.action = 'update';
		this.updatePayload = payload;
		return this;
	}

	eq(field: string, value: unknown) {
		this.filters.set(field, value);
		return this;
	}

	order() {
		return Promise.resolve({
			data: this.state.callerRows.filter((row) =>
				Array.from(this.filters.entries()).every(
					([field, value]) => row[field as keyof ExternalAgentCallerRecord] === value
				)
			),
			error: null
		});
	}

	single() {
		if (this.action === 'upsert' && this.upsertPayload) {
			const existingIndex = this.state.callerRows.findIndex(
				(row) =>
					row.user_id === this.upsertPayload?.user_id &&
					row.provider === this.upsertPayload?.provider &&
					row.caller_key === this.upsertPayload?.caller_key
			);

			const row: ExternalAgentCallerRecord = {
				id:
					existingIndex >= 0
						? this.state.callerRows[existingIndex]!.id
						: '11111111-1111-1111-1111-111111111111',
				user_id: String(this.upsertPayload.user_id),
				provider: String(this.upsertPayload.provider),
				caller_key: String(this.upsertPayload.caller_key),
				token_prefix: String(this.upsertPayload.token_prefix),
				token_hash: String(this.upsertPayload.token_hash),
				status: 'trusted',
				project_scope_mode:
					this.upsertPayload.project_scope_mode === 'all_unrestricted'
						? 'all_unrestricted'
						: 'selected',
				policy: (this.upsertPayload.policy ?? {}) as Record<string, unknown>,
				metadata: (this.upsertPayload.metadata ?? {}) as Record<string, unknown>,
				last_used_at: null,
				created_at: '2026-04-28T00:00:00.000Z',
				updated_at: '2026-04-28T00:00:00.000Z'
			};

			if (existingIndex >= 0) {
				this.state.callerRows[existingIndex] = row;
			} else {
				this.state.callerRows.push(row);
			}

			return Promise.resolve({ data: row, error: null });
		}

		return Promise.resolve({ data: null, error: null });
	}

	maybeSingle() {
		if (this.action === 'select') {
			const row =
				this.state.callerRows.find((entry) =>
					Array.from(this.filters.entries()).every(
						([field, value]) =>
							entry[field as keyof ExternalAgentCallerRecord] === value
					)
				) ?? null;

			return Promise.resolve({ data: row, error: null });
		}

		if (this.action === 'update' && this.updatePayload) {
			const existingIndex = this.state.callerRows.findIndex((row) =>
				Array.from(this.filters.entries()).every(
					([field, value]) => row[field as keyof ExternalAgentCallerRecord] === value
				)
			);

			if (existingIndex < 0) {
				return Promise.resolve({ data: null, error: null });
			}

			const current = this.state.callerRows[existingIndex]!;
			const row: ExternalAgentCallerRecord = {
				...current,
				...(this.updatePayload as Partial<ExternalAgentCallerRecord>)
			};
			this.state.callerRows[existingIndex] = row;
			return Promise.resolve({ data: row, error: null });
		}

		return Promise.resolve({ data: null, error: null });
	}
}

class AgentCallBootstrapLinksQueryBuilderMock {
	private action: 'select' | 'insert' | 'update' | 'delete' | null = null;
	private filters = new Map<string, unknown>();
	private insertPayload: Record<string, unknown> | null = null;
	private updatePayload: Record<string, unknown> | null = null;

	constructor(private readonly state: State) {}

	select() {
		if (!this.action) {
			this.action = 'select';
		}

		return this;
	}

	insert(payload: Record<string, unknown>) {
		this.action = 'insert';
		this.insertPayload = payload;
		return this;
	}

	update(payload: Record<string, unknown>) {
		this.action = 'update';
		this.updatePayload = payload;
		return this;
	}

	delete() {
		this.action = 'delete';
		return this;
	}

	eq(field: string, value: unknown) {
		this.filters.set(field, value);
		return this;
	}

	maybeSingle() {
		if (this.action === 'select') {
			const row =
				this.state.bootstrapRows.find((entry) =>
					Array.from(this.filters.entries()).every(
						([field, value]) =>
							entry[field as keyof AgentCallBootstrapLinkRecord] === value
					)
				) ?? null;

			return Promise.resolve({ data: row, error: null });
		}

		return Promise.resolve({ data: null, error: null });
	}

	then(resolve: (value: { data: unknown; error: null }) => unknown) {
		if (this.action === 'delete') {
			this.state.bootstrapRows = this.state.bootstrapRows.filter(
				(entry) =>
					!Array.from(this.filters.entries()).every(
						([field, value]) =>
							entry[field as keyof AgentCallBootstrapLinkRecord] === value
					)
			);

			return Promise.resolve(resolve({ data: null, error: null }));
		}

		if (this.action === 'insert' && this.insertPayload) {
			this.state.bootstrapRows.push({
				id: '99999999-9999-9999-9999-999999999999',
				user_id: String(this.insertPayload.user_id),
				external_agent_caller_id: String(this.insertPayload.external_agent_caller_id),
				setup_token_hash: String(this.insertPayload.setup_token_hash),
				payload: (this.insertPayload.payload ?? {}) as Record<string, unknown>,
				expires_at: String(this.insertPayload.expires_at),
				last_accessed_at: null,
				created_at: '2026-04-28T00:00:00.000Z',
				updated_at: '2026-04-28T00:00:00.000Z'
			});

			return Promise.resolve(resolve({ data: null, error: null }));
		}

		if (this.action === 'update' && this.updatePayload) {
			const row = this.state.bootstrapRows.find((entry) =>
				Array.from(this.filters.entries()).every(
					([field, value]) => entry[field as keyof AgentCallBootstrapLinkRecord] === value
				)
			);

			if (row) {
				Object.assign(row, this.updatePayload);
			}
		}

		return Promise.resolve(resolve({ data: null, error: null }));
	}
}

class AgentCallUsageQueryBuilderMock {
	private filters = new Map<string, unknown>();
	private inFilters = new Map<string, unknown[]>();
	private gteFilters = new Map<string, string>();
	private rowLimit: number | null = null;

	constructor(private readonly rows: Array<Record<string, unknown>>) {}

	select() {
		return this;
	}

	eq(field: string, value: unknown) {
		this.filters.set(field, value);
		return this;
	}

	in(field: string, values: unknown[]) {
		this.inFilters.set(field, values);
		return this;
	}

	gte(field: string, value: string) {
		this.gteFilters.set(field, value);
		return this;
	}

	order() {
		return this;
	}

	limit(value: number) {
		this.rowLimit = value;
		return this;
	}

	then(resolve: (value: { data: unknown[]; error: null }) => unknown) {
		let rows = this.rows.filter((row) =>
			Array.from(this.filters.entries()).every(([field, value]) => row[field] === value)
		);

		rows = rows.filter((row) =>
			Array.from(this.inFilters.entries()).every(([field, values]) =>
				values.includes(row[field])
			)
		);

		rows = rows.filter((row) =>
			Array.from(this.gteFilters.entries()).every(([field, value]) => {
				const candidate = row[field];
				return typeof candidate === 'string' && candidate >= value;
			})
		);

		if (this.rowLimit !== null) {
			rows = rows.slice(0, this.rowLimit);
		}

		return Promise.resolve(resolve({ data: rows, error: null }));
	}
}

function createAdminMock(state: State) {
	return {
		from: vi.fn((table: string) => {
			if (table === 'onto_projects') {
				const builder = {
					select: () => builder,
					in: (_field: string, ids: string[]) =>
						Promise.resolve({
							data:
								state.projectAccessRows ??
								ids.map((id) => ({
									id,
									external_agent_access: 'standard' as const
								})),
							error: null
						})
				};
				return builder;
			}

			if (table === 'external_agent_callers') {
				return new ExternalAgentCallersQueryBuilderMock(state);
			}

			if (table === 'agent_call_bootstrap_links') {
				return new AgentCallBootstrapLinksQueryBuilderMock(state);
			}

			if (table === 'agent_call_sessions') {
				return new AgentCallUsageQueryBuilderMock(state.sessionRows ?? []);
			}

			if (table === 'agent_call_tool_executions') {
				return new AgentCallUsageQueryBuilderMock(state.executionRows ?? []);
			}

			if (table === 'security_events') {
				return new AgentCallUsageQueryBuilderMock(state.securityEventRows ?? []);
			}

			throw new Error(`Unexpected table ${table}`);
		})
	};
}

function createBuildosAgent(
	overrides: Partial<UserBuildosAgentRecord> = {}
): UserBuildosAgentRecord {
	return {
		id: '22222222-2222-2222-2222-222222222222',
		user_id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
		agent_handle: 'buildos:user:aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
		status: 'active',
		default_policy: {},
		metadata: {},
		created_at: '2026-04-28T00:00:00.000Z',
		updated_at: '2026-04-28T00:00:00.000Z',
		...overrides
	};
}

describe('CallerProvisioningService', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		ensureUserBuildosAgentMock.mockResolvedValue(createBuildosAgent());
		ensureActorIdMock.mockResolvedValue('actor-1');
		fetchProjectSummariesMock.mockResolvedValue([
			{
				id: '44444444-4444-4444-4444-444444444444',
				name: 'Project One',
				is_shared: false
			}
		]);
		hashAgentCallerTokenMock.mockReturnValue('hashed-token');
	});

	it('provisions a trusted caller and returns bearer credentials', async () => {
		const state: State = { callerRows: [], bootstrapRows: [] };
		const { CallerProvisioningService } = await import('./caller-provisioning.service');
		const service = new CallerProvisioningService(createAdminMock(state));

		const response = await service.provisionForUser('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', {
			provider: 'openclaw',
			caller_key: 'openclaw:workspace:test',
			allowed_project_ids: ['44444444-4444-4444-4444-444444444444'],
			metadata: { workspace_name: 'Test Workspace' }
		});

		expect(response.buildos_agent.handle).toBe(
			'buildos:user:aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
		);
		expect(response.caller).toMatchObject({
			provider: 'openclaw',
			caller_key: 'openclaw:workspace:test',
			status: 'trusted',
			project_scope_mode: 'selected',
			scope_mode: 'read_only',
			allowed_ops: BUILDOS_AGENT_READ_OPS,
			allowed_project_ids: ['44444444-4444-4444-4444-444444444444']
		});
		expect(response.credentials.auth_scheme).toBe('Bearer');
		expect(response.credentials.bearer_token.startsWith('boca_')).toBe(true);
		expect(hashAgentCallerTokenMock).toHaveBeenCalledWith(response.credentials.bearer_token);
	});

	it('rejects provisioning when allowed projects are outside the user workspace', async () => {
		const state: State = { callerRows: [], bootstrapRows: [] };
		const { CallerProvisioningService, CallerProvisioningError } = await import(
			'./caller-provisioning.service'
		);
		const service = new CallerProvisioningService(createAdminMock(state));

		await expect(
			service.provisionForUser('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', {
				provider: 'openclaw',
				caller_key: 'openclaw:workspace:test',
				allowed_project_ids: ['55555555-5555-5555-5555-555555555555']
			})
		).rejects.toBeInstanceOf(CallerProvisioningError);
	});

	it('keeps key provisioning from replacing an OAuth caller or claiming OAuth metadata', async () => {
		const { CallerProvisioningService } = await import('./caller-provisioning.service');
		const admin = { from: vi.fn() };
		const service = new CallerProvisioningService(admin);
		for (const request of [
			{ caller_key: 'oauth:registered' },
			{ caller_key: 'local', metadata: { auth_scheme: 'oauth' } }
		]) {
			await expect(
				service.provisionForUser('member', { provider: 'claude', ...request })
			).rejects.toMatchObject({ status: 400 });
		}
		expect(admin.from).not.toHaveBeenCalled();
	});

	it('rejects provisioning when provider is not a safe slug', async () => {
		const state: State = { callerRows: [], bootstrapRows: [] };
		const { CallerProvisioningService, CallerProvisioningError } = await import(
			'./caller-provisioning.service'
		);
		const service = new CallerProvisioningService(createAdminMock(state));

		await expect(
			service.provisionForUser('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', {
				provider: 'OpenClaw Main',
				caller_key: 'openclaw:workspace:test'
			})
		).rejects.toBeInstanceOf(CallerProvisioningError);
	});

	it('rejects an invalid project scope mode instead of silently widening access', async () => {
		const state: State = { callerRows: [], bootstrapRows: [] };
		const { CallerProvisioningService, CallerProvisioningError } = await import(
			'./caller-provisioning.service'
		);
		const service = new CallerProvisioningService(createAdminMock(state));

		await expect(
			service.provisionForUser('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', {
				provider: 'openclaw',
				caller_key: 'openclaw:workspace:test',
				project_scope_mode: 'everything'
			})
		).rejects.toBeInstanceOf(CallerProvisioningError);
	});

	it('rejects write ops when the caller scope is read only', async () => {
		const state: State = { callerRows: [], bootstrapRows: [] };
		const { CallerProvisioningService, CallerProvisioningError } = await import(
			'./caller-provisioning.service'
		);
		const service = new CallerProvisioningService(createAdminMock(state));

		await expect(
			service.provisionForUser('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', {
				provider: 'openclaw',
				caller_key: 'openclaw:workspace:test',
				scope_mode: 'read_only',
				allowed_ops: ['onto.task.update']
			})
		).rejects.toBeInstanceOf(CallerProvisioningError);
	});

	it('provisions read_write callers with explicit allowed ops', async () => {
		const state: State = { callerRows: [], bootstrapRows: [] };
		const { CallerProvisioningService } = await import('./caller-provisioning.service');
		const service = new CallerProvisioningService(createAdminMock(state));

		const response = await service.provisionForUser('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', {
			provider: 'openclaw',
			caller_key: 'openclaw:workspace:test',
			scope_mode: 'read_write',
			allowed_ops: [...BUILDOS_AGENT_READ_OPS, 'onto.task.create', 'onto.task.update']
		});

		expect(response.caller.scope_mode).toBe('read_write');
		expect(response.caller.allowed_ops).toEqual([
			...BUILDOS_AGENT_READ_OPS,
			'onto.task.create',
			'onto.task.update'
		]);
	});

	it('polls only trusted connections owned by the signed-in user and returns setup fields', async () => {
		const grantLastUsedAt = '2026-12-03T00:00:00Z';
		const row = {
			id: 'caller',
			provider: 'claude',
			token_prefix: 'oauth',
			grants: [
				{
					id: 'grant',
					created_at: '2026-12-01T00:00:00Z',
					last_used_at: grantLastUsedAt,
					client: {
						client_id: 'registered',
						client_name: 'Claude',
						registration_source: 'dynamic'
					}
				}
			],
			created_at: '2026-12-01T00:00:00Z',
			last_used_at: null,
			installation_name: 'Claude',
			token_hash: 'private-hash',
			policy: { scope_mode: 'read_only' }
		};
		const query = {
			select: vi.fn().mockReturnThis(),
			eq: vi.fn().mockReturnThis(),
			order: vi.fn(async () => ({
				data: [
					row,
					{
						...row,
						id: 'key',
						token_prefix: 'boca_sample',
						caller_key: 'oauth:legacy',
						grants: []
					},
					{ ...row, id: 'revoked-grant', grants: [] }
				],
				error: null
			}))
		};
		const admin = { from: vi.fn(() => query) };
		const { CallerProvisioningService } = await import('./caller-provisioning.service');
		const result = await new CallerProvisioningService(admin).connectionStatusForUser('member');
		expect(admin.from.mock.calls).toEqual([['external_agent_callers']]);
		expect(query.eq.mock.calls).toEqual([
			['user_id', 'member'],
			['status', 'trusted'],
			['grants.status', 'active'],
			['grants.client.status', 'active']
		]);
		expect(result.callers).toEqual([
			{
				id: 'grant',
				provider: 'claude',
				created_at: row.created_at,
				last_used_at: grantLastUsedAt,
				installation_name: 'Claude',
				client_name: 'Claude',
				name_verified: false,
				method: 'signin'
			},
			{
				id: 'key',
				provider: 'claude',
				created_at: row.created_at,
				last_used_at: null,
				installation_name: 'Claude',
				client_name: null,
				name_verified: false,
				method: 'key'
			}
		]);
	});

	it('lists callers and includes project access metadata without returning bearer tokens', async () => {
		fetchProjectSummariesMock.mockResolvedValueOnce([
			{
				id: '44444444-4444-4444-4444-444444444444',
				name: 'Project One',
				is_shared: true
			}
		]);
		const state: State = {
			callerRows: [
				{
					id: '11111111-1111-1111-1111-111111111111',
					user_id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
					provider: 'openclaw',
					caller_key: 'openclaw:workspace:test',
					token_prefix: 'boca_123456',
					token_hash: 'hashed-token',
					status: 'trusted',
					project_scope_mode: 'selected',
					policy: {
						allowed_project_ids: ['44444444-4444-4444-4444-444444444444']
					},
					metadata: {},
					last_used_at: null,
					created_at: '2026-04-28T00:00:00.000Z',
					updated_at: '2026-04-28T00:00:00.000Z'
				}
			],
			projectAccessRows: [
				{
					id: '44444444-4444-4444-4444-444444444444',
					external_agent_access: 'restricted'
				}
			],
			bootstrapRows: []
		};
		const { CallerProvisioningService } = await import('./caller-provisioning.service');
		const service = new CallerProvisioningService(createAdminMock(state));

		const response = await service.listForUser('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');

		expect(response.callers).toEqual([
			expect.objectContaining({
				provider: 'openclaw',
				caller_key: 'openclaw:workspace:test',
				token_prefix: 'boca_123456',
				scope_mode: 'read_only',
				allowed_ops: BUILDOS_AGENT_READ_OPS
			})
		]);
		expect(response.available_projects).toEqual([
			{
				id: '44444444-4444-4444-4444-444444444444',
				name: 'Project One',
				description: null,
				is_shared: true,
				external_agent_access: 'restricted'
			}
		]);
		expect(JSON.stringify(response)).not.toContain('bearer_token');
	});

	it('includes usage summaries and recent write activity for callers', async () => {
		const state: State = {
			callerRows: [
				{
					id: '11111111-1111-1111-1111-111111111111',
					user_id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
					provider: 'openclaw',
					caller_key: 'openclaw:workspace:test',
					token_prefix: 'boca_123456',
					token_hash: 'hashed-token',
					status: 'trusted',
					project_scope_mode: 'selected',
					policy: {},
					metadata: {},
					last_used_at: '2026-04-28T00:05:00.000Z',
					created_at: '2026-04-28T00:00:00.000Z',
					updated_at: '2026-04-28T00:00:00.000Z'
				}
			],
			bootstrapRows: [],
			sessionRows: [
				{
					id: '22222222-2222-2222-2222-222222222222',
					user_id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
					external_agent_caller_id: '11111111-1111-1111-1111-111111111111',
					status: 'active',
					started_at: new Date().toISOString(),
					ended_at: null,
					updated_at: new Date().toISOString()
				}
			],
			executionRows: [
				{
					id: '33333333-3333-3333-3333-333333333333',
					agent_call_session_id: '22222222-2222-2222-2222-222222222222',
					external_agent_caller_id: '11111111-1111-1111-1111-111111111111',
					user_id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
					op: 'onto.task.create',
					status: 'succeeded',
					args: {
						project_id: '44444444-4444-4444-4444-444444444444',
						title: 'Draft launch plan'
					},
					response_payload: {
						result: {
							task: {
								id: '55555555-5555-5555-5555-555555555555',
								project_id: '44444444-4444-4444-4444-444444444444',
								project_name: 'Project One',
								title: 'Draft launch plan'
							}
						}
					},
					error_payload: null,
					entity_kind: 'task',
					entity_id: '55555555-5555-5555-5555-555555555555',
					started_at: new Date().toISOString(),
					completed_at: new Date().toISOString(),
					created_at: new Date().toISOString(),
					updated_at: new Date().toISOString()
				}
			]
		};
		const { CallerProvisioningService } = await import('./caller-provisioning.service');
		const service = new CallerProvisioningService(createAdminMock(state));

		const response = await service.listForUser('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');

		expect(response.callers[0]?.usage).toMatchObject({
			total_session_count: 1,
			total_write_count: 1,
			successful_write_count: 1,
			project_count: 1
		});
		expect(response.callers[0]?.usage?.recent_activity[0]).toMatchObject({
			op: 'onto.task.create',
			action: 'created',
			status: 'succeeded',
			project_name: 'Project One',
			entity_kind: 'task',
			entity_title: 'Draft launch plan'
		});
		expect(
			response.callers[0]?.usage?.trends.find((trend) => trend.period === 'day')
		).toMatchObject({
			session_count: 1,
			write_count: 1,
			successful_write_count: 1,
			project_count: 1
		});
	});

	it('returns detailed usage analytics for a caller', async () => {
		const now = new Date().toISOString();
		const state: State = {
			callerRows: [
				{
					id: '11111111-1111-1111-1111-111111111111',
					user_id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
					provider: 'openclaw',
					caller_key: 'openclaw:workspace:test',
					token_prefix: 'boca_123456',
					token_hash: 'hashed-token',
					status: 'trusted',
					project_scope_mode: 'selected',
					policy: {},
					metadata: { installation_name: 'Research Agent' },
					last_used_at: now,
					created_at: '2026-04-28T00:00:00.000Z',
					updated_at: '2026-04-28T00:00:00.000Z'
				}
			],
			bootstrapRows: [],
			sessionRows: [
				{
					id: '22222222-2222-2222-2222-222222222222',
					user_id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
					external_agent_caller_id: '11111111-1111-1111-1111-111111111111',
					status: 'ended',
					requested_scope: { mode: 'read_write' },
					granted_scope: { mode: 'read_write' },
					rejection_reason: null,
					started_at: now,
					ended_at: now,
					updated_at: now
				}
			],
			executionRows: [
				{
					id: '33333333-3333-3333-3333-333333333333',
					agent_call_session_id: '22222222-2222-2222-2222-222222222222',
					external_agent_caller_id: '11111111-1111-1111-1111-111111111111',
					user_id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
					op: 'onto.task.get',
					status: 'succeeded',
					args: { task_id: '55555555-5555-5555-5555-555555555555' },
					response_payload: {
						result: {
							task: {
								id: '55555555-5555-5555-5555-555555555555',
								project_id: '44444444-4444-4444-4444-444444444444',
								project_name: 'Project One',
								title: 'Draft launch plan'
							}
						}
					},
					error_payload: null,
					entity_kind: 'task',
					entity_id: '55555555-5555-5555-5555-555555555555',
					started_at: now,
					completed_at: now,
					created_at: now,
					updated_at: now
				},
				{
					id: '66666666-6666-6666-6666-666666666666',
					agent_call_session_id: '22222222-2222-2222-2222-222222222222',
					external_agent_caller_id: '11111111-1111-1111-1111-111111111111',
					user_id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
					op: 'onto.task.update',
					status: 'failed',
					args: {
						project_id: '44444444-4444-4444-4444-444444444444',
						task_id: '55555555-5555-5555-5555-555555555555',
						title: 'Draft launch plan'
					},
					response_payload: null,
					error_payload: { message: 'Task is outside scope' },
					entity_kind: 'task',
					entity_id: '55555555-5555-5555-5555-555555555555',
					started_at: now,
					completed_at: now,
					created_at: now,
					updated_at: now
				}
			],
			securityEventRows: [
				{
					id: '77777777-7777-7777-7777-777777777777',
					created_at: now,
					event_type: 'agent.tool.denied',
					outcome: 'denied',
					severity: 'medium',
					reason: 'op_outside_granted_scope',
					session_id: '22222222-2222-2222-2222-222222222222',
					target_type: null,
					target_id: null,
					external_agent_caller_id: '11111111-1111-1111-1111-111111111111',
					metadata: { op: 'onto.document.update' }
				}
			]
		};
		const { CallerProvisioningService } = await import('./caller-provisioning.service');
		const service = new CallerProvisioningService(createAdminMock(state));

		const response = await service.getUsageDetailForUser(
			'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
			'11111111-1111-1111-1111-111111111111',
			{ range: '30d' }
		);

		expect(response.caller.metadata.installation_name).toBe('Research Agent');
		expect(response.totals).toMatchObject({
			session_count: 1,
			tool_call_count: 2,
			write_count: 1,
			successful_tool_call_count: 1,
			failed_tool_call_count: 1,
			failed_write_count: 1,
			denied_count: 1,
			error_count: 2,
			project_count: 1
		});
		expect(response.operation_breakdown[0]).toMatchObject({
			tool_call_count: 1
		});
		expect(response.project_breakdown[0]).toMatchObject({
			project_id: '44444444-4444-4444-4444-444444444444',
			project_name: 'Project One',
			tool_call_count: 2
		});
		expect(response.sessions[0]).toMatchObject({
			tool_call_count: 2,
			write_count: 1,
			failed_tool_call_count: 1
		});
		expect(response.security_events[0]).toMatchObject({
			event_type: 'agent.tool.denied',
			op: 'onto.document.update'
		});
	});

	it('marks stored caller project scopes that are no longer visible to the user', async () => {
		const state: State = {
			callerRows: [
				{
					id: '11111111-1111-1111-1111-111111111111',
					user_id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
					provider: 'openclaw',
					caller_key: 'openclaw:workspace:test',
					token_prefix: 'boca_123456',
					token_hash: 'hashed-token',
					status: 'trusted',
					project_scope_mode: 'selected',
					policy: {
						allowed_project_ids: [
							'44444444-4444-4444-4444-444444444444',
							'55555555-5555-5555-5555-555555555555'
						]
					},
					metadata: {},
					last_used_at: null,
					created_at: '2026-04-28T00:00:00.000Z',
					updated_at: '2026-04-28T00:00:00.000Z'
				}
			],
			bootstrapRows: []
		};
		const { CallerProvisioningService } = await import('./caller-provisioning.service');
		const service = new CallerProvisioningService(createAdminMock(state));

		const response = await service.listForUser('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');

		expect(response.callers[0]).toMatchObject({
			allowed_project_ids: ['44444444-4444-4444-4444-444444444444'],
			unavailable_project_count: 1
		});
	});

	it('revokes a caller for the user', async () => {
		const state: State = {
			callerRows: [
				{
					id: '11111111-1111-1111-1111-111111111111',
					user_id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
					provider: 'openclaw',
					caller_key: 'openclaw:workspace:test',
					token_prefix: 'boca_123456',
					token_hash: 'hashed-token',
					status: 'trusted',
					project_scope_mode: 'selected',
					policy: {},
					metadata: {},
					last_used_at: null,
					created_at: '2026-04-28T00:00:00.000Z',
					updated_at: '2026-04-28T00:00:00.000Z'
				}
			],
			bootstrapRows: []
		};
		const { CallerProvisioningService } = await import('./caller-provisioning.service');
		const service = new CallerProvisioningService(createAdminMock(state));

		const response = await service.revokeForUser(
			'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
			'11111111-1111-1111-1111-111111111111'
		);

		expect(response.caller.status).toBe('revoked');
		expect(state.callerRows[0]?.status).toBe('revoked');
	});

	it('returns a bootstrap setup prompt and URL when a base URL is provided', async () => {
		const state: State = { callerRows: [], bootstrapRows: [] };
		const { CallerProvisioningService } = await import('./caller-provisioning.service');
		const service = new CallerProvisioningService(createAdminMock(state));

		const response = await service.provisionForUser(
			'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
			{
				provider: 'openclaw',
				caller_key: 'openclaw:workspace:test',
				metadata: { installation_name: 'Test Workspace' }
			},
			{
				baseUrl: 'https://build-os.com'
			}
		);

		expect(response.bootstrap?.instructions_url).toMatch(
			/^https:\/\/build-os\.com\/api\/agent-call\/bootstrap\/bocs_/
		);
		expect(response.bootstrap?.paste_prompt).toContain(
			response.bootstrap?.instructions_url ?? ''
		);
		expect(state.bootstrapRows).toHaveLength(1);
		expect(state.bootstrapRows[0]?.payload).toMatchObject({
			bearer_token_ciphertext: expect.stringMatching(/^enc:v1\./)
		});
		expect(JSON.stringify(state.bootstrapRows[0]?.payload)).not.toContain(
			response.credentials.bearer_token
		);
	});
});
