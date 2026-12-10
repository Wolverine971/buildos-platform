// apps/web/src/lib/utils/api-response.ts
import { json } from '@sveltejs/kit';
import { createHash } from 'crypto';
import type { ApiResponseBody as SharedApiResponse, ApiWarning } from '@buildos/shared-types';

export interface ApiError {
	success: false;
	error: string;
	message?: string;
	code?: string;
	details?: unknown;
	timestamp: string;
}

/**
 * Lets the server hook keep the real cause of a 500 that a route answered with a
 * generic message, so the admin error log shows it instead of "status 500".
 * Installed once by hooks.server.ts; a no-op in tests and scripts.
 */
type InternalErrorReporter = (error: unknown, publicMessage: string) => void;
let internalErrorReporter: InternalErrorReporter | null = null;

export function setInternalErrorReporter(reporter: InternalErrorReporter | null): void {
	internalErrorReporter = reporter;
}

function reportInternalError(error: unknown, publicMessage: string): void {
	try {
		internalErrorReporter?.(error, publicMessage);
	} catch {
		// Reporting must never change the response.
	}
}

// Cache configuration interface
export interface CacheConfig {
	maxAge?: number; // in seconds, default 300 (5 minutes)
	public?: boolean; // public vs private cache, default false (opt in for shared data)
	staleWhileRevalidate?: number; // SWR time in seconds
	mustRevalidate?: boolean; // force revalidation
}

export interface ApiResponseMetadata {
	requestId?: string;
}

// Common HTTP status codes
export const HttpStatus = {
	OK: 200,
	CREATED: 201,
	BAD_REQUEST: 400,
	UNAUTHORIZED: 401,
	FORBIDDEN: 403,
	NOT_FOUND: 404,
	REQUEST_TIMEOUT: 408,
	CONFLICT: 409,
	UNPROCESSABLE_ENTITY: 422,
	TOO_MANY_REQUESTS: 429,
	INTERNAL_SERVER_ERROR: 500,
	SERVICE_UNAVAILABLE: 503
} as const;

// Common error codes for better client handling
export const ErrorCode = {
	// Authentication errors
	UNAUTHORIZED: 'UNAUTHORIZED',
	EMAIL_NOT_CONFIRMED: 'EMAIL_NOT_CONFIRMED',
	FORBIDDEN: 'FORBIDDEN',
	SESSION_EXPIRED: 'SESSION_EXPIRED',

	// Validation errors
	INVALID_REQUEST: 'INVALID_REQUEST',
	MISSING_FIELD: 'MISSING_FIELD',
	INVALID_FIELD: 'INVALID_FIELD',

	// Resource errors
	NOT_FOUND: 'NOT_FOUND',
	ALREADY_EXISTS: 'ALREADY_EXISTS',

	// Operation errors
	OPERATION_FAILED: 'OPERATION_FAILED',
	RATE_LIMITED: 'RATE_LIMITED',
	TIMEOUT: 'TIMEOUT',

	// System errors
	INTERNAL_ERROR: 'INTERNAL_ERROR',
	DATABASE_ERROR: 'DATABASE_ERROR',
	SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE'
} as const;

// Helper function to generate ETag from data
function generateETag(data: any): string {
	const hash = createHash('md5');
	hash.update(JSON.stringify(data));
	return `"${hash.digest('hex')}"`;
}

/** If-None-Match holds the fingerprint (a CDN may have marked it weak with W/ on the way). */
function etagMatches(ifNoneMatch: string | null, etag: string): boolean {
	if (!ifNoneMatch) return false;
	return ifNoneMatch
		.split(',')
		.map((tag) => tag.trim().replace(/^W\//, ''))
		.some((tag) => tag === etag || tag === '*');
}

// Helper function to build cache control header
function buildCacheControl(config: CacheConfig): string {
	const parts: string[] = [];

	// Most JSON responses are per-user; a shared cache must never store them
	// unless the caller explicitly marks the payload public.
	if (config.public === true) {
		parts.push('public');
	} else {
		parts.push('private');
	}

	if (config.maxAge !== undefined) {
		parts.push(`max-age=${config.maxAge}`);
	}

	if (config.staleWhileRevalidate !== undefined) {
		parts.push(`stale-while-revalidate=${config.staleWhileRevalidate}`);
	}

	if (config.mustRevalidate) {
		parts.push('must-revalidate');
	}

	return parts.join(', ');
}

function buildSuccessPayload<T = unknown>(
	data?: T,
	message?: string,
	warnings?: ApiWarning[],
	metadata?: ApiResponseMetadata
): SharedApiResponse<T> {
	return {
		success: true,
		data,
		message,
		warnings,
		timestamp: new Date().toISOString(),
		requestId: metadata?.requestId
	};
}

function buildErrorPayload(
	message: string,
	status: number,
	code?: string,
	details?: unknown,
	warnings?: ApiWarning[],
	metadata?: ApiResponseMetadata
): SharedApiResponse<never> {
	return {
		success: false,
		error: message,
		message,
		code,
		details,
		warnings,
		timestamp: new Date().toISOString(),
		requestId: metadata?.requestId
	};
}

export class ApiResponse {
	// Success responses with optional caching
	static success<T = unknown>(
		data?: T,
		message?: string,
		cacheConfig?: CacheConfig,
		metadata?: ApiResponseMetadata
	) {
		const response = json(buildSuccessPayload(data, message, undefined, metadata));

		if (cacheConfig) {
			response.headers.set('Cache-Control', buildCacheControl(cacheConfig));
			if (data) {
				response.headers.set('ETag', generateETag(data));
			}
		}

		if (metadata?.requestId) {
			response.headers.set('X-Request-Id', metadata.requestId);
		}

		return response;
	}

	static created<T = unknown>(
		data?: T,
		message?: string,
		cacheConfig?: CacheConfig,
		metadata?: ApiResponseMetadata
	) {
		const response = json(buildSuccessPayload(data, message, undefined, metadata), {
			status: HttpStatus.CREATED
		});

		if (cacheConfig) {
			response.headers.set('Cache-Control', buildCacheControl(cacheConfig));
			if (data) {
				response.headers.set('ETag', generateETag(data));
			}
		}

		if (metadata?.requestId) {
			response.headers.set('X-Request-Id', metadata.requestId);
		}

		return response;
	}

	/**
	 * A success answer the browser can re-check almost for free. It carries a fingerprint
	 * (ETag); when the browser asks again with it and nothing changed, the answer is an empty
	 * 304 and the browser hands the caller the copy it already has. Meant for endpoints read on
	 * a timer: a poll that finds nothing new costs a few hundred bytes instead of the whole list.
	 * `fingerprintOf` leaves out fields that change on every read (a "read at" time) when the
	 * reader does not need them fresh.
	 */
	static revalidated<T = unknown>(
		request: Request,
		data: T,
		options: { fingerprintOf?: unknown } = {}
	) {
		const etag = generateETag('fingerprintOf' in options ? options.fingerprintOf : data);
		const headers = { ETag: etag, 'Cache-Control': 'private, no-cache' };
		if (etagMatches(request.headers.get('if-none-match'), etag)) {
			return new Response(null, { status: 304, headers });
		}
		const response = this.success(data);
		for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
		return response;
	}

	// Helper method for cacheable responses
	static cached<T = unknown>(
		data?: T,
		message?: string,
		maxAge: number = 300,
		options?: Partial<CacheConfig>
	) {
		return this.success(data, message, { maxAge, ...options });
	}

	// Error responses
	static error(
		message: string,
		status: number = HttpStatus.INTERNAL_SERVER_ERROR,
		code?: string,
		details?: unknown,
		metadata?: ApiResponseMetadata
	) {
		const response = json(
			buildErrorPayload(message, status, code, details, undefined, metadata),
			{
				status
			}
		);

		if (metadata?.requestId) {
			response.headers.set('X-Request-Id', metadata.requestId);
		}

		return response;
	}

	// Common error responses
	static badRequest(message: string = 'Invalid request', details?: any) {
		return this.error(message, HttpStatus.BAD_REQUEST, ErrorCode.INVALID_REQUEST, details);
	}

	static unauthorized(message: string = 'Unauthorized') {
		return this.error(message, HttpStatus.UNAUTHORIZED, ErrorCode.UNAUTHORIZED);
	}

	static sessionRequired(message: string = 'Authentication required') {
		return this.error(message, HttpStatus.UNAUTHORIZED, ErrorCode.SESSION_EXPIRED);
	}

	static forbidden(message: string = 'Forbidden') {
		return this.error(message, HttpStatus.FORBIDDEN, ErrorCode.FORBIDDEN);
	}

	static notFound(resource: string = 'Resource') {
		return this.error(`${resource} not found`, HttpStatus.NOT_FOUND, ErrorCode.NOT_FOUND);
	}

	static conflict(message: string = 'Resource already exists') {
		return this.error(message, HttpStatus.CONFLICT, ErrorCode.ALREADY_EXISTS);
	}

	static validationError(field: string, message: string) {
		return this.error(
			`Validation error: ${message}`,
			HttpStatus.UNPROCESSABLE_ENTITY,
			ErrorCode.INVALID_FIELD,
			{ field }
		);
	}

	static internalError(error: unknown, message: string = 'Internal server error') {
		// Log the actual error for debugging
		console.error('Internal error:', error);
		reportInternalError(error, message);

		// Don't expose internal error details to client
		return this.error(message, HttpStatus.INTERNAL_SERVER_ERROR, ErrorCode.INTERNAL_ERROR);
	}

	static databaseError(error: any) {
		console.error('Database error:', error);
		reportInternalError(error, 'Database operation failed');

		// Handle specific Supabase/PostgreSQL errors
		if (error.code === '23505') {
			return this.conflict('Resource already exists');
		}
		if (error.code === 'PGRST116') {
			return this.notFound();
		}

		return this.error(
			'Database operation failed',
			HttpStatus.INTERNAL_SERVER_ERROR,
			ErrorCode.DATABASE_ERROR
		);
	}

	static timeout(message: string = 'Operation timed out') {
		return this.error(message, HttpStatus.REQUEST_TIMEOUT, ErrorCode.TIMEOUT);
	}
}

// Helper to safely parse JSON request body
export async function parseRequestBody<T = any>(request: Request): Promise<T | null> {
	try {
		return await request.json();
	} catch {
		return null;
	}
}

// Helper to ensure authenticated user for API endpoints
export async function requireAuth(locals: App.Locals) {
	const { session, user } = await locals.safeGetSession();

	if (!session) {
		return { error: ApiResponse.sessionRequired() };
	}

	if (!user) {
		// Have session but no user record - this is an edge case
		console.error('User has session but no user record:', session.user.id);
		return {
			error: ApiResponse.unauthorized(
				'Account setup incomplete. Please try logging in again.'
			)
		};
	}

	return { user };
}
