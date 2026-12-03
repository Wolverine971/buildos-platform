// apps/web/src/lib/services/errorLogger.service.test.ts
import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@buildos/shared-types';
import type { ErrorSortKey } from '$lib/types/error-log-sort';
import { ErrorLoggerService } from './errorLogger.service';

type ErrorRow = {
	id: string;
	endpoint: string | null;
	error_message: string | null;
	operation_type: string | null;
	metadata: Record<string, unknown> | null;
	severity: 'critical' | 'error' | 'warning' | 'info';
	resolved: boolean;
	created_at: string;
	user_id?: string | null;
	error_type?: string;
	project_sort?: string;
};

type UserRow = {
	id: string;
	email: string;
	name?: string | null;
};

class FakeQuery<T extends Record<string, any>>
	implements
		PromiseLike<{
			data: T[] | T | null;
			error: null;
		}>
{
	private filters: Array<(row: T) => boolean> = [];
	private orders: Array<{ column: string; ascending: boolean }> = [];
	private rangeStart: number | null = null;
	private rangeEnd: number | null = null;
	private isSingle = false;
	private headCount = false;
	private limitCount: number | null = null;

	constructor(private readonly rows: T[]) {}

	select(_columns: string, options?: { count?: string; head?: boolean }) {
		this.headCount = Boolean(options?.head);
		return this;
	}

	// The real filter is a superset of hideable rows; the classifier decides.
	or(_filter: string) {
		return this;
	}

	not(column: string, operator: string, value: unknown) {
		expect(operator).toBe('is');
		this.filters.push((row) => row[column] !== value);
		return this;
	}

	gte(column: string, value: string) {
		this.filters.push((row) => row[column] >= value);
		return this;
	}

	lt(column: string, value: string) {
		this.filters.push((row) => row[column] < value);
		return this;
	}

	limit(count: number) {
		this.limitCount = count;
		return this;
	}

	order(column: string, options?: { ascending?: boolean }) {
		this.orders.push({ column, ascending: options?.ascending ?? true });
		return this;
	}

	range(start: number, end: number) {
		this.rangeStart = start;
		this.rangeEnd = end;
		return this;
	}

	eq(column: string, value: unknown) {
		this.filters.push((row) => row[column] === value);
		return this;
	}

	in(column: string, values: unknown[]) {
		this.filters.push((row) => values.includes(row[column]));
		return this;
	}

	single() {
		this.isSingle = true;
		return this;
	}

	private async execute() {
		let data = this.rows.filter((row) => this.filters.every((filter) => filter(row)));

		data.sort((a, b) => {
			for (const { column, ascending } of this.orders) {
				const left = a[column];
				const right = b[column];
				if (left === right) continue;
				if (left == null) return 1;
				if (right == null) return -1;
				return (left > right ? 1 : -1) * (ascending ? 1 : -1);
			}
			return 0;
		});

		if (this.rangeStart !== null && this.rangeEnd !== null) {
			data = data.slice(this.rangeStart, this.rangeEnd + 1);
		}
		if (this.limitCount !== null) data = data.slice(0, this.limitCount);
		if (this.headCount) {
			return { data: null, count: data.length, error: null } as any;
		}

		return {
			data: this.isSingle ? (data[0] ?? null) : data,
			error: null
		};
	}

	then<TResult1 = { data: T[] | T | null; error: null }, TResult2 = never>(
		onfulfilled?:
			| ((value: { data: T[] | T | null; error: null }) => TResult1 | PromiseLike<TResult1>)
			| null,
		onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
	): Promise<TResult1 | TResult2> {
		return this.execute().then(onfulfilled, onrejected);
	}
}

class FakeSupabase {
	constructor(
		private tables: {
			error_logs: ErrorRow[];
			users: UserRow[];
		}
	) {}

	from(table: 'admin_error_log_list' | 'error_logs' | 'users') {
		if (table === 'users') return new FakeQuery(this.tables.users);
		if (table === 'error_logs') {
			const tables = this.tables;
			const deletable = {
				delete: () => ({
					in: async (_column: string, ids: string[]) => {
						const before = tables.error_logs.length;
						tables.error_logs = tables.error_logs.filter(
							(row) => !ids.includes(row.id)
						);
						return { count: before - tables.error_logs.length, error: null };
					}
				})
			};
			// Mirror the json-path aliases the service selects for the classifier.
			return Object.assign(
				new FakeQuery(
					this.tables.error_logs.map((row) => ({
						...row,
						meta_status: row.metadata?.status,
						meta_route_id: row.metadata?.routeId,
						meta_client_url: row.metadata?.clientUrl,
						meta_report_kind: row.metadata?.reportKind,
						meta_same_origin_referer: row.metadata?.sameOriginReferer
					}))
				),
				deletable
			);
		}
		expect(table).toBe('admin_error_log_list');
		return new FakeQuery(
			this.tables.error_logs.map((row) => ({
				...row,
				user: this.tables.users.find((user) => user.id === row.user_id),
				user_sort: this.tables.users.find((user) => user.id === row.user_id)?.email,
				is_resolved: row.resolved,
				severity_rank: { info: 1, warning: 2, error: 3, critical: 4 }[row.severity]
			}))
		);
	}
}

function makeNoiseError(id: string, createdAt: string): ErrorRow {
	return {
		id,
		endpoint: '/wp-admin/setup-config.php',
		error_message: 'Not found: /wp-admin/setup-config.php',
		operation_type: 'hooks.handle_error',
		metadata: { routeId: null },
		severity: 'warning',
		resolved: false,
		created_at: createdAt
	};
}

function makeVisibleError(
	id: string,
	createdAt: string,
	overrides: Partial<ErrorRow> = {}
): ErrorRow {
	return {
		id,
		endpoint: '/admin/errors',
		error_message: 'Request failed with status 500',
		operation_type: 'hooks.handle_error',
		metadata: { routeId: '/admin/errors', status: 500 },
		severity: 'error',
		resolved: false,
		created_at: createdAt,
		...overrides
	};
}

function createService(errorLogs: ErrorRow[], users: UserRow[] = []) {
	return ErrorLoggerService.getInstance(
		new FakeSupabase({
			error_logs: errorLogs,
			users
		}) as unknown as SupabaseClient<Database>
	);
}

function createLoggingSupabase(insertedEntries: Array<Record<string, any>>, loggedId: string) {
	return {
		rpc: vi.fn(async (fn: string, args: { p_entry: Record<string, any> }) => {
			expect(fn).toBe('log_client_error');
			insertedEntries.push(args.p_entry);
			return { data: loggedId, error: null };
		})
	};
}

describe('ErrorLoggerService', () => {
	it('omits malformed project IDs without dropping the original error log', async () => {
		const insertedEntries: Array<Record<string, any>> = [];
		const supabase = createLoggingSupabase(insertedEntries, 'logged-error-1');
		const service = ErrorLoggerService.getInstance(
			supabase as unknown as SupabaseClient<Database>
		);

		const loggedId = await service.logError(
			{
				code: '22P02',
				message: 'invalid input syntax for type uuid: "preview-project"'
			},
			{
				projectId: 'preview-project',
				endpoint: '/api/onto/comments',
				httpMethod: 'GET',
				operationType: 'comments_project_fetch'
			}
		);

		expect(loggedId).toBe('logged-error-1');
		expect(insertedEntries).toHaveLength(1);
		expect(insertedEntries[0]?.project_id).toBeUndefined();
		expect(insertedEntries[0]?.metadata).toMatchObject({
			invalid_context_project_id: 'preview-project',
			project_id_omitted_reason: 'invalid_uuid',
			originalError: {
				code: '22P02',
				message: 'invalid input syntax for type uuid: "preview-project"'
			}
		});
	});

	it('preserves valid UUID record IDs that contain phone-like digit runs', async () => {
		const insertedEntries: Array<Record<string, any>> = [];
		const supabase = createLoggingSupabase(insertedEntries, 'logged-error-uuid');
		const service = ErrorLoggerService.getInstance(
			supabase as unknown as SupabaseClient<Database>
		);
		const taskId = 'f544b10d-c28f-4309-8952-18cefc33be8a';

		const loggedId = await service.logError(
			{ code: 'PGRST116', message: 'The result contains 0 rows' },
			{
				recordId: taskId,
				endpoint: `/api/onto/tasks/${taskId}`,
				httpMethod: 'GET',
				operationType: 'task_fetch'
			}
		);

		expect(loggedId).toBe('logged-error-uuid');
		expect(insertedEntries).toHaveLength(1);
		expect(insertedEntries[0]?.record_id).toBe(taskId);
		expect(insertedEntries[0]?.metadata).not.toHaveProperty('invalid_context_record_id');
	});

	it('omits malformed record IDs without dropping the original error log', async () => {
		const insertedEntries: Array<Record<string, any>> = [];
		const supabase = createLoggingSupabase(insertedEntries, 'logged-error-invalid-record');
		const service = ErrorLoggerService.getInstance(
			supabase as unknown as SupabaseClient<Database>
		);

		const loggedId = await service.logError(new Error('Task lookup failed'), {
			recordId: 'not-a-task-uuid',
			operationType: 'task_fetch'
		});

		expect(loggedId).toBe('logged-error-invalid-record');
		expect(insertedEntries[0]?.record_id).toBeUndefined();
		expect(insertedEntries[0]?.metadata).toMatchObject({
			invalid_context_record_id: 'not-a-task-uuid',
			record_id_omitted_reason: 'invalid_uuid'
		});
	});

	it('stores IPv4 addresses verbatim instead of the sanitizer phone redaction', async () => {
		const insertedEntries: Array<Record<string, any>> = [];
		const supabase = createLoggingSupabase(insertedEntries, 'logged-error-ip');
		const service = ErrorLoggerService.getInstance(
			supabase as unknown as SupabaseClient<Database>
		);

		const loggedId = await service.logError(
			{ code: '500', message: 'boom' },
			{
				ipAddress: '203.0.113.7',
				endpoint: '/api/agent/v2/stream',
				httpMethod: 'POST'
			}
		);

		expect(loggedId).toBe('logged-error-ip');
		expect(insertedEntries).toHaveLength(1);
		expect(insertedEntries[0]?.ip_address).toBe('203.0.113.7');
	});

	it('stores null for a malformed ip address instead of rejecting the inet insert', async () => {
		const insertedEntries: Array<Record<string, any>> = [];
		const supabase = createLoggingSupabase(insertedEntries, 'logged-error-bad-ip');
		const service = ErrorLoggerService.getInstance(
			supabase as unknown as SupabaseClient<Database>
		);

		const loggedId = await service.logError(
			{ code: '500', message: 'boom' },
			{
				ipAddress: '[redacted-phone]',
				endpoint: '/api/agent/v2/stream',
				httpMethod: 'POST'
			}
		);

		expect(loggedId).toBe('logged-error-bad-ip');
		expect(insertedEntries).toHaveLength(1);
		expect(insertedEntries[0]?.ip_address).toBeNull();
	});

	it('redacts credentials from provider errors before persistence', async () => {
		const insertedEntries: Array<Record<string, any>> = [];
		const supabase = createLoggingSupabase(insertedEntries, 'logged-error-redacted');
		const service = ErrorLoggerService.getInstance(
			supabase as unknown as SupabaseClient<Database>
		);

		await service.logError({
			message: 'Request failed with Authorization: Bearer provider-secret',
			config: {
				headers: { authorization: 'Bearer provider-secret' },
				access_token: 'access-secret'
			}
		});

		const serialized = JSON.stringify(insertedEntries[0]);
		expect(serialized).not.toContain('provider-secret');
		expect(serialized).not.toContain('access-secret');
		expect(insertedEntries[0]?.error_message).toContain('[redacted]');
	});

	it('redacts content keys in payloads but keeps error diagnostics', async () => {
		const insertedEntries: Array<Record<string, any>> = [];
		const supabase = createLoggingSupabase(insertedEntries, 'logged-error-content');
		const service = ErrorLoggerService.getInstance(
			supabase as unknown as SupabaseClient<Database>
		);

		await service.logDatabaseError(
			{
				name: 'PostgrestError',
				code: '23505',
				message: 'duplicate key value violates unique constraint',
				details: 'Failing row contains (Acme rebrand launch plan)'
			},
			'INSERT',
			'emails',
			undefined,
			{
				operation: 'logRichEmailData',
				subject: 'Maya updated Acme rebrand',
				category: 'digest'
			}
		);

		const entry = insertedEntries[0]!;
		expect(entry.operation_payload).toEqual({
			operation: 'logRichEmailData',
			subject: '[redacted]',
			category: 'digest'
		});
		expect(entry.metadata.originalError).toMatchObject({
			name: 'PostgrestError',
			code: '23505',
			details: '[redacted]'
		});
		expect(JSON.stringify(entry)).not.toContain('Acme');
	});

	it('sanitizes calendar error context before persisting it', async () => {
		const insertedEntries: Array<Record<string, any>> = [];
		const supabase = createLoggingSupabase(insertedEntries, 'logged-calendar-error');
		const service = ErrorLoggerService.getInstance(
			supabase as unknown as SupabaseClient<Database>
		);
		const projectId = '11111111-1111-4111-8111-111111111111';

		await service.logCalendarError(
			new Error('Google API 404'),
			'update',
			projectId,
			projectId,
			{
				projectId,
				calendarEventId: 'evt_123',
				calendarId: 'person@example.com',
				reason: 'Not found',
				summary: 'Therapy with Dr. Lee',
				syncToken: 'secret-sync-token'
			}
		);

		const entry = insertedEntries[0]!;
		expect(entry.project_id).toBe(projectId);
		expect(entry.operation_payload).toMatchObject({
			calendarEventId: 'evt_123',
			calendarId: '[redacted-email]',
			reason: 'Not found'
		});
		expect(entry.metadata).toMatchObject({
			projectId,
			summary: '[redacted]',
			syncToken: '[redacted]'
		});
		expect(JSON.stringify(entry)).not.toMatch(/Therapy|person@example\.com|secret-sync-token/);
	});

	it('retains an explicitly submitted login email for admin diagnostics', async () => {
		const insertedEntries: Array<Record<string, any>> = [];
		const supabase = createLoggingSupabase(insertedEntries, 'logged-auth-error');
		const service = ErrorLoggerService.getInstance(
			supabase as unknown as SupabaseClient<Database>
		);

		await service.logError(new Error('Email not confirmed'), {
			submittedEmail: ' Login.User@AOL.com ',
			endpoint: '/api/auth/login',
			httpMethod: 'POST',
			operationType: 'auth_login',
			metadata: {
				emailDomain: 'aol.com',
				password: 'never-store-this'
			}
		});

		expect(insertedEntries[0]?.metadata).toMatchObject({
			submittedEmail: 'login.user@aol.com',
			emailDomain: 'aol.com',
			password: '[redacted]'
		});
		expect(JSON.stringify(insertedEntries[0])).not.toContain('never-store-this');
	});

	it('scans past suppressed noise and paginates displayable errors', async () => {
		const baseTime = Date.parse('2026-04-03T12:00:00.000Z');
		const noise = Array.from({ length: 260 }, (_, index) =>
			makeNoiseError(`noise-${index + 1}`, new Date(baseTime - index * 1000).toISOString())
		);
		const actionable = [
			makeVisibleError('visible-1', new Date(baseTime - 261_000).toISOString(), {
				user_id: 'user-1'
			}),
			makeVisibleError('visible-2', new Date(baseTime - 262_000).toISOString())
		];
		const service = createService(
			[...noise, ...actionable],
			[{ id: 'user-1', email: 'ops@example.com', name: 'Ops' }]
		);

		const firstPage = await service.getRecentErrorsPage(1, 1, { resolved: false });
		const secondPage = await service.getRecentErrorsPage(2, 1, { resolved: false });

		expect(firstPage.errors.map((error) => error.id)).toEqual(['visible-1']);
		expect(firstPage.errors[0]?.user?.email).toBe('ops@example.com');
		expect(firstPage.hasMore).toBe(true);
		expect(secondPage.errors.map((error) => error.id)).toEqual(['visible-2']);
		expect(secondPage.hasMore).toBe(false);
	});

	it('orders actionable errors across page boundaries with stable ties', async () => {
		const service = createService([
			makeVisibleError('info', '2026-04-04', { severity: 'info' }),
			makeVisibleError('second', '2026-04-01', { severity: 'critical' }),
			makeNoiseError('hidden', '2026-04-05'),
			makeVisibleError('first', '2026-04-01', { severity: 'critical' }),
			makeVisibleError('warning', '2026-04-02', { severity: 'warning' }),
			makeVisibleError('closed', '2026-04-06', { severity: 'critical', resolved: true })
		]);
		const filter = { resolved: false };
		const sort = { key: 'severity', direction: 'desc' } as const;
		const first = await service.getRecentErrorsPage(1, 2, filter, sort);
		const second = await service.getRecentErrorsPage(2, 2, filter, sort);
		expect(first.errors.map((row) => row.id)).toEqual(['first', 'second']);
		expect(first.hasMore).toBe(true);
		expect(second.errors.map((row) => row.id)).toEqual(['warning', 'info']);
		expect(second.hasMore).toBe(false);
		const reverse = await service.getRecentErrorsPage(1, 2, filter, {
			...sort,
			direction: 'asc'
		});
		expect(reverse.errors.map((row) => row.id)).toEqual(['info', 'warning']);
	});

	it.each<[ErrorSortKey, string[]]>([
		['date', ['b', 'a']],
		['severity', ['a', 'b']],
		['type', ['b', 'a']],
		['message', ['a', 'b']],
		['user', ['b', 'a']],
		['project', ['a', 'b']],
		['status', ['b', 'a']]
	])('sorts %s in both directions', async (key, expected) => {
		const service = createService(
			[
				makeVisibleError('a', '2026-05-02', {
					severity: 'warning',
					error_type: 'tool_execution',
					error_message: 'Alpha',
					user_id: '1',
					project_sort: 'alpha',
					resolved: true
				}),
				makeVisibleError('b', '2026-05-01', {
					severity: 'error',
					error_type: 'api_error',
					error_message: 'Zulu',
					user_id: '2',
					project_sort: 'zulu'
				})
			],
			[
				{ id: '1', email: 'z@example.com' },
				{ id: '2', email: 'a@example.com' }
			]
		);
		for (const direction of ['asc', 'desc'] as const) {
			const page = await service.getRecentErrorsPage(1, 2, undefined, { key, direction });
			expect(page.errors.map((row) => row.id)).toEqual(
				direction === 'asc' ? expected : [...expected].reverse()
			);
		}
	});

	it('counts only displayable errors in the summary', async () => {
		vi.useFakeTimers();
		try {
			const now = new Date('2026-04-03T12:00:00.000Z');
			vi.setSystemTime(now);
			const service = createService([
				makeNoiseError('noise-1', new Date(now.getTime() - 1_000).toISOString()),
				makeVisibleError(
					'visible-open',
					new Date(now.getTime() - 5 * 60 * 1000).toISOString()
				),
				makeVisibleError(
					'visible-critical',
					new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString(),
					{
						severity: 'critical'
					}
				),
				makeVisibleError(
					'visible-resolved',
					new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000).toISOString(),
					{
						resolved: true,
						severity: 'warning'
					}
				)
			]);

			const summary = await service.getErrorSummary();

			expect(summary).toEqual({
				total_errors: 3,
				unresolved_errors: 2,
				critical_errors: 1,
				errors_last_24h: 2,
				error_trend: 0
			});
		} finally {
			vi.useRealTimers();
		}
	});

	it('purges hidden rows in resumable chunks and keeps real errors', async () => {
		const baseTime = Date.parse('2026-04-03T12:00:00.000Z');
		const at = (index: number) => new Date(baseTime - index * 1000).toISOString();
		const rows = [
			makeVisibleError('real-1', at(0)),
			makeNoiseError('noise-1', at(1)),
			makeNoiseError('noise-2', at(2)),
			makeVisibleError('real-2', at(3)),
			makeNoiseError('noise-3', at(4))
		];
		const service = createService(rows);

		const first = await service.purgeNonActionableNoise({ maxRows: 3, batchSize: 3 });
		expect(first).toMatchObject({ scanned: 3, deleted: 2, stoppedAtLimit: true });
		expect(first.nextCursor).toBe(at(2));

		const second = await service.purgeNonActionableNoise({
			maxRows: 3,
			batchSize: 3,
			before: first.nextCursor
		});
		expect(second).toMatchObject({
			scanned: 2,
			deleted: 1,
			stoppedAtLimit: false,
			nextCursor: null
		});

		const summary = await service.getErrorSummary();
		expect(summary.total_errors).toBe(2);
	});
});
