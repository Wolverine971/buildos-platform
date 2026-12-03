// apps/web/src/lib/services/errorLogger.service.ts
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@buildos/shared-types';
import type {
	ErrorLogEntry,
	ErrorContext,
	ErrorType,
	ErrorSeverity,
	LLMMetadata,
	ErrorSummary
} from '$lib/types/error-logging';
import { errorSortColumns, initialErrorSort, type ErrorLogSort } from '$lib/types/error-log-sort';
import { browser } from '$app/environment';
import {
	isPurgeablePersistedErrorNoise,
	shouldDisplayPersistedErrorLog
} from '$lib/utils/error-observability';
import { isValidUUID } from '$lib/utils/operations/validation-utils';
import { sanitizeLogData, sanitizeLogText } from '$lib/utils/logging-helpers';

type ErrorLogFilters = {
	userId?: string;
	projectId?: string;
	errorType?: ErrorType;
	severity?: ErrorSeverity;
	resolved?: boolean;
};

type PurgeNoiseOptions = {
	batchSize?: number;
	maxRows?: number;
	/** Resume below this created_at (the previous call's nextCursor). */
	before?: string | null;
};

export type PurgeNoiseResult = {
	deleted: number;
	scanned: number;
	stoppedAtLimit: boolean;
	/** Pass back as `before` to keep going; null when the table is fully scanned. */
	nextCursor: string | null;
};

// Only these rows can ever be hidden by shouldDisplayPersistedErrorLog: generic
// hook/client events (most of them with a non-5xx status) and local-dev rows.
// Every other row is always shown, so the summary counts it with plain SQL.
const NOISE_CANDIDATE_FILTER = [
	'operation_type.in.(hooks.handle_error,client_fetch_network)',
	'environment.ilike.development',
	'metadata->>clientUrl.ilike.*localhost*',
	'metadata->>clientUrl.ilike.*127.0.0.1*',
	'metadata->>clientUrl.ilike.*0.0.0.0*',
	'and(operation_type.in.(hooks.response_status,client_fetch_http),or(metadata->>status.lt.500,metadata->>status.is.null))'
].join(',');

// Just the fields the noise classifier reads, so scans move kilobytes, not stacks.
const NOISE_CLASSIFIER_COLUMNS =
	'id, created_at, endpoint, environment, error_message, operation_type, severity, resolved, ' +
	'meta_status:metadata->status, meta_route_id:metadata->routeId, ' +
	'meta_client_url:metadata->clientUrl, meta_report_kind:metadata->reportKind, ' +
	'meta_same_origin_referer:metadata->sameOriginReferer';

type NoiseClassifierRow = {
	id: string;
	created_at: string;
	endpoint: string | null;
	environment: string | null;
	error_message: string | null;
	operation_type: string | null;
	severity: string | null;
	resolved: boolean | null;
	meta_status?: unknown;
	meta_route_id?: unknown;
	meta_client_url?: unknown;
	meta_report_kind?: unknown;
	meta_same_origin_referer?: unknown;
};

function toClassifierEntry(row: NoiseClassifierRow) {
	const metadata: Record<string, unknown> = {};
	if (row.meta_status !== undefined && row.meta_status !== null)
		metadata.status = row.meta_status;
	if (row.meta_route_id !== undefined) metadata.routeId = row.meta_route_id;
	if (row.meta_client_url != null) metadata.clientUrl = row.meta_client_url;
	if (row.meta_report_kind != null) metadata.reportKind = row.meta_report_kind;
	if (row.meta_same_origin_referer != null)
		metadata.sameOriginReferer = row.meta_same_origin_referer;
	return {
		endpoint: row.endpoint,
		environment: row.environment,
		error_message: row.error_message,
		operation_type: row.operation_type,
		metadata
	};
}

const EMPTY_ERROR_SUMMARY: ErrorSummary = {
	total_errors: 0,
	unresolved_errors: 0,
	critical_errors: 0,
	errors_last_24h: 0,
	error_trend: 0
};

const EXPLICIT_ERROR_TYPES = new Set<ErrorType>([
	'brain_dump_processing',
	'api_error',
	'database_error',
	'validation_error',
	'llm_error',
	'tool_execution',
	'calendar_sync_error',
	'calendar_delete_error',
	'calendar_update_error',
	'email_delivery_failure',
	'unknown'
]);

function isExplicitErrorType(value: unknown): value is ErrorType {
	return typeof value === 'string' && EXPLICIT_ERROR_TYPES.has(value as ErrorType);
}

function getNodeEnv(): Record<string, string | undefined> {
	return typeof process !== 'undefined' && process.env ? process.env : {};
}

export class ErrorLoggerService {
	private static instances = new WeakMap<SupabaseClient<Database>, ErrorLoggerService>();
	private supabase: SupabaseClient<Database>;
	private environment: 'development' | 'staging' | 'production';
	private appVersion: string = this.detectAppVersion();

	private constructor(supabase: SupabaseClient<Database>) {
		this.supabase = supabase;
		this.environment = this.detectEnvironment();
	}

	public static getInstance(supabase: SupabaseClient<Database>): ErrorLoggerService {
		const existing = ErrorLoggerService.instances.get(supabase);
		if (existing) {
			return existing;
		}
		const instance = new ErrorLoggerService(supabase);
		ErrorLoggerService.instances.set(supabase, instance);
		return instance;
	}

	private detectEnvironment(): 'development' | 'staging' | 'production' {
		if (typeof window !== 'undefined' && window.location) {
			const hostname = window.location.hostname;
			if (hostname === 'localhost' || hostname === '127.0.0.1') {
				return 'development';
			} else if (hostname.includes('staging')) {
				return 'staging';
			}
			return 'production';
		}

		const env = getNodeEnv();
		return env.NODE_ENV === 'production' ? 'production' : 'development';
	}

	private detectAppVersion(): string {
		const env = getNodeEnv();
		return env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) || env.npm_package_version || '1.0.0';
	}

	private getBrowserInfo(): Record<string, any> | undefined {
		if (!browser) return undefined;

		return {
			userAgent: navigator.userAgent,
			platform: navigator.platform,
			language: navigator.language,
			screenResolution: `${window.screen.width}x${window.screen.height}`,
			timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
			viewport: `${window.innerWidth}x${window.innerHeight}`,
			colorDepth: window.screen.colorDepth,
			cookieEnabled: navigator.cookieEnabled,
			onLine: navigator.onLine
		};
	}

	private extractErrorInfo(error: any): {
		message: string;
		stack?: string;
		code?: string;
	} {
		if (error instanceof Error) {
			return {
				message: error.message,
				stack: error.stack,
				code: (error as any).code
			};
		} else if (typeof error === 'string') {
			return { message: error };
		} else if (error && typeof error === 'object') {
			return {
				message: error.message || JSON.stringify(error),
				stack: error.stack,
				code: error.code || error.error_code
			};
		}
		return { message: String(error) };
	}

	private async resolveUserFilter(userId?: string): Promise<string | null | undefined> {
		if (!userId || !userId.includes('@')) {
			return userId;
		}

		const { data: userData } = await this.supabase
			.from('users')
			.select('id')
			.eq('email', userId)
			.single();

		return userData?.id ?? null;
	}

	private buildErrorLogsQuery(
		selectClause: string,
		filters: ErrorLogFilters | undefined,
		sort: ErrorLogSort
	) {
		const column = errorSortColumns.find(({ key }) => key === sort.key)!;
		let query = this.supabase
			.from('admin_error_log_list')
			.select(selectClause)
			.order(column.field, { ascending: sort.direction === 'asc', nullsFirst: false });
		if (sort.key !== 'date') query = query.order('created_at', { ascending: false });
		query = query.order('id', { ascending: true });

		if (filters?.userId) {
			query = query.eq('user_id', filters.userId);
		}
		if (filters?.projectId) {
			query = query.eq('project_id', filters.projectId);
		}
		if (filters?.errorType) {
			query = query.eq('error_type', filters.errorType);
		}
		if (filters?.severity) {
			query = query.eq('severity', filters.severity);
		}
		if (filters?.resolved !== undefined) {
			query = query.eq('is_resolved', filters.resolved);
		}

		return query;
	}

	private async insertErrorLog(errorEntry: Record<string, unknown>): Promise<{
		data: { id: string } | null;
		error: { code?: string; message?: string } | null;
	}> {
		const { data, error } = await (this.supabase.rpc as any)('log_client_error', {
			p_entry: errorEntry
		});

		return {
			data: typeof data === 'string' ? { id: data } : null,
			error
		};
	}

	private async getVisibleErrorRows(
		selectClause: string,
		filters: ErrorLogFilters | undefined,
		visibleTargetCount: number,
		batchSize: number,
		sort: ErrorLogSort = initialErrorSort()
	): Promise<{ rows: ErrorLogEntry[]; exhausted: boolean }> {
		const resolvedUserId = await this.resolveUserFilter(filters?.userId);
		if (resolvedUserId === null) {
			return { rows: [], exhausted: true };
		}

		const resolvedFilters =
			resolvedUserId === filters?.userId ? filters : { ...filters, userId: resolvedUserId };
		const visibleRows: ErrorLogEntry[] = [];
		let offset = 0;

		while (visibleRows.length < visibleTargetCount) {
			const { data, error } = await this.buildErrorLogsQuery(
				selectClause,
				resolvedFilters,
				sort
			).range(offset, offset + batchSize - 1);

			if (error) {
				throw error;
			}

			if (!data || data.length === 0) {
				return { rows: visibleRows, exhausted: true };
			}

			const displayableEntries = (data as unknown as ErrorLogEntry[]).filter(
				shouldDisplayPersistedErrorLog
			);
			visibleRows.push(...displayableEntries);

			if (data.length < batchSize) {
				return { rows: visibleRows, exhausted: true };
			}

			offset += data.length;
		}

		return { rows: visibleRows, exhausted: false };
	}

	private safeJsonValue(
		value: unknown,
		depth: number,
		seen: WeakSet<object> = new WeakSet()
	): unknown {
		if (depth < 0) return '[Truncated]';
		if (value === null || value === undefined) return value;

		const valueType = typeof value;
		if (valueType === 'string' || valueType === 'number' || valueType === 'boolean') {
			return value;
		}
		if (valueType === 'bigint') {
			return value.toString();
		}
		if (valueType === 'symbol') {
			return value.toString();
		}
		if (valueType === 'function') {
			return `[Function ${(value as Function).name || 'anonymous'}]`;
		}

		if (value instanceof Date) {
			return value.toISOString();
		}

		if (value instanceof Error) {
			const errObj = value as unknown as object;
			if (seen.has(errObj)) return '[Circular]';
			seen.add(errObj);

			const serialized: Record<string, unknown> = {
				name: value.name,
				message: value.message,
				stack: value.stack
			};

			const cause = (value as any).cause;
			if (cause !== undefined) {
				serialized.cause = this.safeJsonValue(cause, depth - 1, seen);
			}

			for (const [key, nested] of Object.entries(value as any)) {
				if (key in serialized) continue;
				serialized[key] = this.safeJsonValue(nested, depth - 1, seen);
			}

			return serialized;
		}

		if (valueType !== 'object') {
			return String(value);
		}

		const obj = value as object;
		if (seen.has(obj)) return '[Circular]';
		seen.add(obj);

		if (Array.isArray(value)) {
			const limited = value.slice(0, 50);
			return limited.map((item) => this.safeJsonValue(item, depth - 1, seen));
		}

		const entries = Object.entries(value as Record<string, unknown>).slice(0, 50);
		const result: Record<string, unknown> = {};
		for (const [key, nested] of entries) {
			result[key] = this.safeJsonValue(nested, depth - 1, seen);
		}
		return result;
	}

	private serializeErrorForStorage(error: unknown): unknown {
		try {
			return this.safeJsonValue(error, 3);
		} catch (serializationError) {
			return {
				message: 'Failed to serialize error',
				serializationError: String(serializationError)
			};
		}
	}

	private determineErrorType(error: any, context?: ErrorContext): ErrorType {
		const errorMessage = typeof error === 'string' ? error : error?.message || '';
		const errorCode = error?.code || '';
		const explicitErrorType =
			context?.metadata?.errorType ??
			context?.metadata?.error_type ??
			context?.operationPayload?.errorType ??
			context?.operationPayload?.error_type;

		if (isExplicitErrorType(explicitErrorType)) {
			return explicitErrorType;
		}

		if (context?.operationType === 'tool_execution') {
			return 'tool_execution';
		}

		if (
			context?.brainDumpId ||
			errorMessage.toLowerCase().includes('brain') ||
			errorMessage.toLowerCase().includes('dump')
		) {
			return 'brain_dump_processing';
		}
		if (
			context?.llmMetadata ||
			errorMessage.toLowerCase().includes('llm') ||
			errorMessage.toLowerCase().includes('openai') ||
			errorMessage.toLowerCase().includes('token')
		) {
			return 'llm_error';
		}
		if (
			errorCode?.startsWith('22') ||
			errorCode?.startsWith('23') ||
			errorMessage.toLowerCase().includes('database') ||
			errorMessage.toLowerCase().includes('sql')
		) {
			return 'database_error';
		}
		if (
			errorMessage.toLowerCase().includes('validation') ||
			errorMessage.toLowerCase().includes('invalid')
		) {
			return 'validation_error';
		}
		if (
			errorMessage.toLowerCase().includes('api') ||
			errorMessage.toLowerCase().includes('fetch') ||
			errorMessage.toLowerCase().includes('network')
		) {
			return 'api_error';
		}
		return 'unknown';
	}

	private determineSeverity(error: any, errorType: ErrorType): ErrorSeverity {
		const errorMessage = typeof error === 'string' ? error : error?.message || '';

		if (
			errorType === 'database_error' ||
			errorMessage.toLowerCase().includes('critical') ||
			errorMessage.toLowerCase().includes('fatal')
		) {
			return 'critical';
		}
		if (errorType === 'validation_error' || errorMessage.toLowerCase().includes('warning')) {
			return 'warning';
		}
		if (errorMessage.toLowerCase().includes('info')) {
			return 'info';
		}
		return 'error';
	}

	private normalizeUuidForStorage(value?: string): {
		uuid?: string;
		invalidValue?: string;
	} {
		const trimmedValue = value?.trim();
		if (!trimmedValue) {
			return {};
		}

		if (isValidUUID(trimmedValue)) {
			return { uuid: trimmedValue };
		}

		return {
			invalidValue: sanitizeLogText(trimmedValue, 200)
		};
	}

	// Error metadata normally redacts all email-shaped strings. Some anonymous
	// auth failures have no user ID, so retain an explicitly supplied, valid
	// email to make those failures attributable in the admin error browser.
	private normalizeSubmittedEmailForStorage(value?: string): string | undefined {
		const normalized = value?.trim().toLowerCase();
		if (!normalized || normalized.length > 254) return undefined;
		if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) return undefined;
		return normalized;
	}

	// error_logs.ip_address is a PostgreSQL inet column and the sanitizer's
	// phone-number redaction rewrites IPv4 digit runs into "[redacted-phone]",
	// which the insert then rejects. Validate the ORIGINAL value and store a
	// well-formed address or nothing.
	private normalizeIpForStorage(value?: string): string | null {
		const trimmed = value?.trim().replace(/^\[/, '').replace(/\]$/, '');
		if (!trimmed) return null;
		const ipv4Parts = trimmed.split('.');
		if (
			ipv4Parts.length === 4 &&
			ipv4Parts.every((part) => {
				if (!/^\d{1,3}$/.test(part)) return false;
				const numeric = Number(part);
				return numeric >= 0 && numeric <= 255;
			})
		) {
			return trimmed;
		}
		if (/^[0-9a-f:]+$/i.test(trimmed) && trimmed.includes(':') && !trimmed.includes(':::')) {
			const doubleColons = trimmed.match(/::/g)?.length ?? 0;
			const groups = trimmed.split(':').filter(Boolean);
			if (
				doubleColons <= 1 &&
				groups.length <= 8 &&
				groups.every((group) => group.length <= 4) &&
				(doubleColons === 1 || groups.length === 8)
			) {
				return trimmed;
			}
		}
		return null;
	}

	public async logError(
		error: any,
		context?: ErrorContext,
		severity?: ErrorSeverity
	): Promise<string | null> {
		try {
			const sanitizedError = sanitizeLogData(error, {
				maxStringLength: 2000,
				maxDepth: 5,
				maxEntries: 50
			}) as any;
			// Plain provider error objects commonly use `message`/`stack` keys. Those
			// are diagnostic fields, not user-message payloads, so retain a redacted
			// version even though generic metadata redacts keys named `message`.
			if (
				error &&
				typeof error === 'object' &&
				sanitizedError &&
				typeof sanitizedError === 'object'
			) {
				if (typeof error.message === 'string') {
					sanitizedError.message = sanitizeLogText(error.message, 2000);
				}
				if (typeof error.stack === 'string') {
					sanitizedError.stack = sanitizeLogText(error.stack, 8000);
				}
				// Same for the error class name, which the generic `name` key redaction hides.
				if (typeof error.name === 'string') {
					sanitizedError.name = sanitizeLogText(error.name, 200);
				}
			}
			const sanitizedContext = context
				? (sanitizeLogData(context, {
						maxStringLength: 2000,
						maxDepth: 5,
						maxEntries: 50
					}) as ErrorContext)
				: undefined;
			const errorInfo = this.extractErrorInfo(sanitizedError);
			const errorType = this.determineErrorType(sanitizedError, sanitizedContext);
			const finalSeverity = severity || this.determineSeverity(sanitizedError, errorType);
			// UUID-looking strings can contain digit runs that the text sanitizer
			// intentionally treats as phone numbers. Normalize database UUID fields
			// from the original context so redaction cannot turn a valid UUID into an
			// invalid value such as "[redacted-phone]" before insertion.
			const normalizedUser = this.normalizeUuidForStorage(context?.userId);
			const normalizedProject = this.normalizeUuidForStorage(context?.projectId);
			const normalizedBrainDump = this.normalizeUuidForStorage(context?.brainDumpId);
			const normalizedRecord = this.normalizeUuidForStorage(context?.recordId);
			const submittedEmail = this.normalizeSubmittedEmailForStorage(context?.submittedEmail);

			const errorEntry = {
				error_type: errorType,
				error_code: errorInfo.code,
				error_message: errorInfo.message,
				error_stack: errorInfo.stack,
				severity: finalSeverity,

				user_id: normalizedUser.uuid,
				project_id: normalizedProject.uuid,
				brain_dump_id: normalizedBrainDump.uuid,

				endpoint: sanitizedContext?.endpoint,
				http_method: sanitizedContext?.httpMethod,
				request_id: sanitizedContext?.requestId || this.generateRequestId(),
				user_agent: browser ? navigator.userAgent : sanitizedContext?.userAgent,
				ip_address: this.normalizeIpForStorage(context?.ipAddress),

				llm_provider: sanitizedContext?.llmMetadata?.provider,
				llm_model: sanitizedContext?.llmMetadata?.model,
				prompt_tokens: sanitizedContext?.llmMetadata?.promptTokens,
				completion_tokens: sanitizedContext?.llmMetadata?.completionTokens,
				total_tokens: sanitizedContext?.llmMetadata?.totalTokens,
				response_time_ms: sanitizedContext?.llmMetadata?.responseTimeMs,
				llm_temperature: sanitizedContext?.llmMetadata?.temperature,
				llm_max_tokens: sanitizedContext?.llmMetadata?.maxTokens,

				operation_type: sanitizedContext?.operationType,
				table_name: sanitizedContext?.tableName,
				record_id: normalizedRecord.uuid,
				operation_payload: sanitizedContext?.operationPayload,

				metadata: {
					...sanitizedContext?.metadata,
					...(submittedEmail ? { submittedEmail } : {}),
					...(normalizedUser.invalidValue
						? {
								invalid_context_user_id: normalizedUser.invalidValue,
								user_id_omitted_reason: 'invalid_uuid'
							}
						: {}),
					...(normalizedProject.invalidValue
						? {
								invalid_context_project_id: normalizedProject.invalidValue,
								project_id_omitted_reason: 'invalid_uuid'
							}
						: {}),
					...(normalizedBrainDump.invalidValue
						? {
								invalid_context_brain_dump_id: normalizedBrainDump.invalidValue,
								brain_dump_id_omitted_reason: 'invalid_uuid'
							}
						: {}),
					...(normalizedRecord.invalidValue
						? {
								invalid_context_record_id: normalizedRecord.invalidValue,
								record_id_omitted_reason: 'invalid_uuid'
							}
						: {}),
					originalError: this.serializeErrorForStorage(sanitizedError),
					timestamp: new Date().toISOString()
				},
				environment: this.environment,
				app_version: this.appVersion,
				browser_info: browser ? this.getBrowserInfo() : sanitizedContext?.browserInfo
			};

			const { data, error: insertError } = await this.insertErrorLog(errorEntry);

			if (insertError) {
				console.error('Failed to log error to database:', insertError);
				this.logToConsole(errorEntry, sanitizedError);
				return null;
			}

			if (data && data.id) {
				console.log(`Error logged with ID: ${data.id}`);
				return data.id;
			}

			return null;
		} catch (loggingError) {
			console.error('Error logger failed:', loggingError);
			this.logToConsole(
				sanitizeLogData({ error, context }, { maxStringLength: 2000 }),
				sanitizeLogData(error, { maxStringLength: 2000 })
			);
			return null;
		}
	}

	public async logBrainDumpError(
		error: any,
		brainDumpId: string,
		llmMetadata?: LLMMetadata,
		additionalContext?: Partial<ErrorContext>
	): Promise<string | null> {
		const context: ErrorContext = {
			brainDumpId,
			llmMetadata,
			...additionalContext,
			metadata: {
				...additionalContext?.metadata,
				errorSource: 'brain_dump_processing'
			}
		};

		return this.logError(error, context);
	}

	public async logDatabaseError(
		error: any,
		operation: string,
		tableName: string,
		recordId?: string,
		payload?: any
	): Promise<string | null> {
		const context: ErrorContext = {
			operationType: operation,
			tableName,
			recordId,
			operationPayload: payload,
			metadata: {
				errorSource: 'database_operation'
			}
		};

		return this.logError(error, context, 'critical');
	}

	public async logAPIError(
		error: any,
		endpoint: string,
		method: string,
		userId?: string,
		payload?: any
	): Promise<string | null> {
		const context: ErrorContext = {
			endpoint,
			httpMethod: method,
			userId,
			operationPayload: payload,
			metadata: {
				errorSource: 'api_request'
			}
		};

		return this.logError(error, context);
	}

	public async logCalendarError(
		error: any,
		operation: 'delete' | 'update' | 'create' | 'sync',
		taskId: string,
		userId?: string,
		additionalContext?: {
			calendarEventId?: string;
			calendarId?: string;
			projectId?: string;
			reason?: string;
			taskStatus?: string;
			taskStartDate?: string;
			[key: string]: any; // Allow additional properties for extensibility
		}
	): Promise<string | null> {
		const errorType: ErrorType =
			operation === 'delete'
				? 'calendar_delete_error'
				: operation === 'update'
					? 'calendar_update_error'
					: 'calendar_sync_error';
		const safeContext = additionalContext
			? (sanitizeLogData(additionalContext, {
					maxStringLength: 2000,
					maxDepth: 5,
					maxEntries: 50
				}) as NonNullable<typeof additionalContext>)
			: undefined;

		const context: ErrorContext = {
			userId,
			// Raw so a valid UUID is never replaced by a redaction marker.
			projectId: additionalContext?.projectId,
			operationType: `calendar_${operation}`,
			tableName: 'task_calendar_events',
			recordId: taskId,
			operationPayload: {
				calendarEventId: safeContext?.calendarEventId,
				calendarId: safeContext?.calendarId,
				reason: safeContext?.reason,
				taskStatus: safeContext?.taskStatus,
				taskStartDate: safeContext?.taskStartDate
			},
			metadata: {
				errorSource: 'calendar_operation',
				operation,
				...safeContext
			}
		};

		// Force the error type
		const errorInfo = this.extractErrorInfo(error);
		const finalSeverity = operation === 'delete' ? 'warning' : 'error';

		try {
			const normalizedUser = this.normalizeUuidForStorage(context.userId);
			const normalizedProject = this.normalizeUuidForStorage(context.projectId);
			const normalizedRecord = this.normalizeUuidForStorage(context.recordId);
			const errorEntry = {
				error_type: errorType,
				error_code: errorInfo.code,
				error_message: errorInfo.message,
				error_stack: errorInfo.stack,
				severity: finalSeverity,

				user_id: normalizedUser.uuid,
				project_id: normalizedProject.uuid,

				endpoint: context.endpoint,
				http_method: context.httpMethod,
				request_id: this.generateRequestId(),
				user_agent: browser ? navigator.userAgent : undefined,

				operation_type: context.operationType,
				table_name: context.tableName,
				record_id: normalizedRecord.uuid,
				operation_payload: context.operationPayload,

				metadata: {
					...context.metadata,
					...(normalizedUser.invalidValue
						? {
								invalid_context_user_id: normalizedUser.invalidValue,
								user_id_omitted_reason: 'invalid_uuid'
							}
						: {}),
					...(normalizedProject.invalidValue
						? {
								invalid_context_project_id: normalizedProject.invalidValue,
								project_id_omitted_reason: 'invalid_uuid'
							}
						: {}),
					...(normalizedRecord.invalidValue
						? {
								invalid_context_record_id: normalizedRecord.invalidValue,
								record_id_omitted_reason: 'invalid_uuid'
							}
						: {})
				},
				environment: this.environment,
				app_version: this.appVersion,
				browser_info: browser ? this.getBrowserInfo() : undefined
			};

			const { data, error: insertError } = await this.insertErrorLog(errorEntry);

			if (insertError) {
				console.error('Failed to log calendar error to database:', insertError);
				this.logToConsole(errorEntry, error);
				return null;
			}

			if (data && data.id) {
				console.log(`Calendar error logged with ID: ${data.id}`);
				return data.id;
			}

			return null;
		} catch (loggingError) {
			console.error('Calendar error logger failed:', loggingError);
			this.logToConsole({ error, context }, error);
			return null;
		}
	}

	public async getRecentErrorsPage(
		page: number = 1,
		limit: number = 50,
		filters?: ErrorLogFilters,
		sort: ErrorLogSort = initialErrorSort()
	): Promise<{ errors: ErrorLogEntry[]; hasMore: boolean }> {
		const safePage = Math.max(page, 1);
		const safeLimit = Math.max(limit, 1);
		const offset = (safePage - 1) * safeLimit;
		const visibleTargetCount = offset + safeLimit + 1;
		const batchSize = Math.max(safeLimit * 2, 100);
		const { rows } = await this.getVisibleErrorRows(
			'*',
			filters,
			visibleTargetCount,
			batchSize,
			sort
		);
		const pageErrors = rows.slice(offset, offset + safeLimit);

		return {
			errors: pageErrors,
			hasMore: rows.length > offset + safeLimit
		};
	}

	public async getRecentErrors(
		limit: number = 50,
		filters?: ErrorLogFilters
	): Promise<ErrorLogEntry[]> {
		const { errors } = await this.getRecentErrorsPage(1, limit, filters);
		return errors;
	}

	public async resolveError(
		errorId: string,
		resolvedBy: string,
		resolutionNotes?: string
	): Promise<boolean> {
		const { error } = await this.supabase
			.from('error_logs')
			.update({
				resolved: true,
				resolved_at: new Date().toISOString(),
				resolved_by: resolvedBy,
				resolution_notes: resolutionNotes
			} as any)
			.eq('id', errorId);

		if (error) {
			console.error('Failed to resolve error:', error);
			return false;
		}

		return true;
	}

	public async countStoredErrors(): Promise<number> {
		const { count, error } = await this.supabase
			.from('error_logs')
			.select('id', { count: 'exact', head: true });
		if (error) throw error;
		return count ?? 0;
	}

	public async purgeNonActionableNoise(
		options: PurgeNoiseOptions = {}
	): Promise<PurgeNoiseResult> {
		const batchSize = Math.min(Math.max(options.batchSize ?? 1000, 1), 1000);
		const maxRows = Math.min(Math.max(options.maxRows ?? 10_000, batchSize), 50_000);
		let scanned = 0;
		let deleted = 0;
		let lastCreatedAt: string | null = options.before ?? null;
		let exhausted = false;

		while (scanned < maxRows) {
			const limit = Math.min(batchSize, maxRows - scanned);
			let query = this.supabase
				.from('error_logs')
				.select(NOISE_CLASSIFIER_COLUMNS)
				.order('created_at', { ascending: false })
				.limit(limit);

			if (lastCreatedAt) {
				query = query.lt('created_at', lastCreatedAt);
			}

			const { data, error } = await query;
			if (error) {
				throw error;
			}

			const rows = (data ?? []) as unknown as NoiseClassifierRow[];
			scanned += rows.length;

			const purgeIds = rows
				.filter((row) => row.id && isPurgeablePersistedErrorNoise(toClassifierEntry(row)))
				.map((row) => row.id);

			if (purgeIds.length > 0) {
				const { count, error: deleteError } = await this.supabase
					.from('error_logs')
					.delete({ count: 'exact' })
					.in('id', purgeIds);

				if (deleteError) {
					throw deleteError;
				}

				deleted += count ?? purgeIds.length;
			}

			lastCreatedAt = rows[rows.length - 1]?.created_at ?? lastCreatedAt;
			if (rows.length < limit) {
				exhausted = true;
				break;
			}
		}

		return {
			deleted,
			scanned,
			stoppedAtLimit: !exhausted,
			nextCursor: exhausted ? null : lastCreatedAt
		};
	}

	/**
	 * Header counts for the admin error page. Plain SQL counts for every bucket,
	 * minus the few rows the noise classifier hides. Only rows matching
	 * NOISE_CANDIDATE_FILTER are fetched (narrow columns), so this stays fast no
	 * matter how many real errors are stored.
	 */
	public async getErrorSummary(filters?: ErrorLogFilters): Promise<ErrorSummary> {
		try {
			const resolvedUserId = await this.resolveUserFilter(filters?.userId);
			if (resolvedUserId === null) {
				return { ...EMPTY_ERROR_SUMMARY };
			}

			const now = Date.now();
			const yesterday = new Date(now - 24 * 60 * 60 * 1000).toISOString();
			const lastWeek = new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString();

			const scoped = <Q extends { eq: (column: string, value: unknown) => Q }>(query: Q) => {
				let next = query;
				if (resolvedUserId) next = next.eq('user_id', resolvedUserId);
				if (filters?.projectId) next = next.eq('project_id', filters.projectId);
				if (filters?.errorType) next = next.eq('error_type', filters.errorType);
				if (filters?.severity) next = next.eq('severity', filters.severity);
				return next;
			};
			const count = async (
				narrow: (query: any) => any = (query) => query
			): Promise<number> => {
				const { count: value, error } = await narrow(
					scoped(
						this.supabase
							.from('error_logs')
							.select('id', { count: 'exact', head: true }) as any
					)
				);
				if (error) throw error;
				return value ?? 0;
			};

			const [total, unresolved, critical, last24h, lastWeekTotal, noiseRows] =
				await Promise.all([
					count(),
					count((q) => q.not('resolved', 'is', true)),
					count((q) => q.not('resolved', 'is', true).eq('severity', 'critical')),
					count((q) => q.gte('created_at', yesterday)),
					count((q) => q.gte('created_at', lastWeek).lt('created_at', yesterday)),
					this.getHiddenNoiseRows(scoped)
				]);

			let hiddenUnresolved = 0;
			let hiddenCritical = 0;
			let hiddenLast24h = 0;
			let hiddenLastWeek = 0;
			for (const row of noiseRows) {
				if (!row.resolved) {
					hiddenUnresolved += 1;
					if (row.severity === 'critical') hiddenCritical += 1;
				}
				if (row.created_at >= yesterday) hiddenLast24h += 1;
				else if (row.created_at >= lastWeek) hiddenLastWeek += 1;
			}

			const errorsLast24h = last24h - hiddenLast24h;
			const weeklyAverage = (lastWeekTotal - hiddenLastWeek) / 7;
			const errorTrend =
				weeklyAverage > 0 ? ((errorsLast24h - weeklyAverage) / weeklyAverage) * 100 : 0;

			return {
				total_errors: total - noiseRows.length,
				unresolved_errors: unresolved - hiddenUnresolved,
				critical_errors: critical - hiddenCritical,
				errors_last_24h: errorsLast24h,
				error_trend: Math.round(errorTrend)
			};
		} catch (error) {
			console.error('Failed to fetch error summary:', error);
			return { ...EMPTY_ERROR_SUMMARY };
		}
	}

	private async getHiddenNoiseRows(
		scoped: <Q extends { eq: (column: string, value: unknown) => Q }>(query: Q) => Q
	): Promise<NoiseClassifierRow[]> {
		const pageSize = 1000;
		const hidden: NoiseClassifierRow[] = [];
		for (let offset = 0; ; offset += pageSize) {
			const { data, error } = await (
				scoped(
					this.supabase
						.from('error_logs')
						.select(NOISE_CLASSIFIER_COLUMNS)
						.or(NOISE_CANDIDATE_FILTER) as any
				) as any
			)
				.order('created_at', { ascending: false })
				.order('id', { ascending: true })
				.range(offset, offset + pageSize - 1);
			if (error) throw error;
			const rows = (data ?? []) as NoiseClassifierRow[];
			for (const row of rows) {
				if (!shouldDisplayPersistedErrorLog(toClassifierEntry(row))) hidden.push(row);
			}
			if (rows.length < pageSize) return hidden;
		}
	}

	private generateRequestId(): string {
		return `req_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
	}

	private logToConsole(data: any, originalError: any): void {
		console.group('🔴 Error Logger Fallback (Database logging failed)');
		console.error('Original Error:', originalError);
		console.log('Error Context:', data);
		console.log('Timestamp:', new Date().toISOString());
		console.groupEnd();
	}
}
