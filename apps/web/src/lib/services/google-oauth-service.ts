// apps/web/src/lib/services/google-oauth-service.ts
import { createGoogleAgentOAuthService } from '$lib/server/google-agent-oauth';
import { OAuth2Client } from 'google-auth-library';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { CalendarTokens } from '../../app';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { ErrorLoggerService } from './errorLogger.service';
import {
	buildEncryptedCalendarTokenPatch,
	decodeStoredCalendarTokens
} from '$lib/server/calendar-token-crypto';
import {
	GOOGLE_CALENDAR_LEGACY_FULL_SCOPE,
	GOOGLE_CALENDAR_SCOPES,
	hasRequiredGoogleCalendarScopes
} from '@buildos/shared-agent-ops/calendar/google-calendar-credential.service';

const LEGACY_REVOKE_TIMEOUT_MS = 5000;
export const LEGACY_CALENDAR_STATE_TTL_MS = 10 * 60_000;

export interface GoogleOAuthCredentials {
	clientId?: string | null;
	clientSecret?: string | null;
}

export interface GoogleOAuthRuntimeOptions {
	agentAccess?: boolean;
	/** Server-only authority for deleting protected legacy webhook state. */
	protectedCleanupSupabase?: SupabaseClient;
}

export interface CalendarStatus {
	isConnected: boolean;
	lastSync?: string | null;
	scope?: string | null;
	google_email?: string | null;
}

export interface CalendarAuthState {
	userId: string;
	redirectPath?: string;
	nonce: string;
	issuedAt: number;
}

export interface TokenRefreshResult {
	success: boolean;
	error?: string;
	requiresReconnect?: boolean;
}

export interface AutoRefreshResult {
	refreshed: boolean;
	error?: string;
	requiresReconnect?: boolean;
}

const CALENDAR_IDENTITY_SCOPES = ['https://www.googleapis.com/auth/userinfo.email', 'openid'];
const CALENDAR_REQUESTED_SCOPES = [...GOOGLE_CALENDAR_SCOPES, ...CALENDAR_IDENTITY_SCOPES];
const LEGACY_CALENDAR_ALLOWED_SCOPES = new Set([
	GOOGLE_CALENDAR_LEGACY_FULL_SCOPE,
	...CALENDAR_REQUESTED_SCOPES
]);

type CalendarScopeCheck = 'ok' | 'missing' | 'unexpected';

/**
 * Checks a fresh Calendar grant. People can untick permissions on Google's consent screen, so
 * a partial grant is reported separately from an over-scoped (unexpected) one.
 */
function checkCalendarGrantScopes(scope: unknown): CalendarScopeCheck {
	if (typeof scope !== 'string' || scope.trim() === '') return 'missing';
	const scopes = scope.split(/\s+/).filter(Boolean);
	if (!scopes.every((grantedScope) => LEGACY_CALENDAR_ALLOWED_SCOPES.has(grantedScope))) {
		return 'unexpected';
	}
	return hasRequiredGoogleCalendarScopes(scopes) ? 'ok' : 'missing';
}

function getPrivateEnv(name: string): string | undefined {
	return normalizeCredential(process.env[name]);
}

function normalizeCredential(value: string | null | undefined): string | undefined {
	if (typeof value !== 'string') return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

function resolveGoogleOAuthCredentials(credentials?: GoogleOAuthCredentials): {
	clientId: string;
	clientSecret: string;
} {
	return {
		clientId:
			normalizeCredential(credentials?.clientId) ??
			getPrivateEnv('PRIVATE_GOOGLE_CLIENT_ID') ??
			getPrivateEnv('GOOGLE_CLIENT_ID') ??
			'',
		clientSecret:
			normalizeCredential(credentials?.clientSecret) ??
			getPrivateEnv('PRIVATE_GOOGLE_CLIENT_SECRET') ??
			getPrivateEnv('GOOGLE_CLIENT_SECRET') ??
			''
	};
}

export class GoogleOAuthConnectionError extends Error {
	public readonly requiresReconnection: boolean;

	constructor(message: string, requiresReconnection = false) {
		super(message);
		this.name = 'GoogleOAuthConnectionError';
		this.requiresReconnection = requiresReconnection;
	}
}

export function isGoogleOAuthReconnectError(error: unknown): boolean {
	if (error instanceof GoogleOAuthConnectionError) {
		return error.requiresReconnection;
	}
	if (!error || typeof error !== 'object') return false;
	const candidate = error as { name?: unknown; requiresReconnection?: unknown };
	return (
		candidate.name === 'GoogleOAuthConnectionError' && candidate.requiresReconnection === true
	);
}

function isPermanentGoogleGrantFailure(error: unknown): boolean {
	if (!error || typeof error !== 'object') return false;
	const candidate = error as {
		message?: unknown;
		response?: { data?: { error?: unknown; error_description?: unknown } };
	};
	const providerCode = candidate.response?.data?.error;
	const description = candidate.response?.data?.error_description;
	const message = [candidate.message, description]
		.filter((value): value is string => typeof value === 'string')
		.join(' ')
		.toLowerCase();
	return (
		providerCode === 'invalid_grant' ||
		message.includes('invalid_grant') ||
		message.includes('expired or revoked')
	);
}

export type SafeGoogleOAuthErrorDiagnostic = {
	name: string;
	code?: string | number;
	status?: number;
	providerCode?: string;
};

const SAFE_OAUTH_ERROR_NAMES = new Set([
	'AbortError',
	'Error',
	'FetchError',
	'GaxiosError',
	'GoogleOAuthConnectionError'
]);
const SAFE_OAUTH_ERROR_CODES = new Set([
	'ABORT_ERR',
	'ECONNREFUSED',
	'ECONNRESET',
	'ENOTFOUND',
	'ETIMEDOUT'
]);
const SAFE_GOOGLE_PROVIDER_CODES = new Set([
	'access_denied',
	'invalid_client',
	'invalid_grant',
	'temporarily_unavailable'
]);

/**
 * OAuth library errors can retain the complete token request (including the
 * client secret) in response/config fields. Keep logs useful without ever
 * serializing the original error, its message, response body, or stack.
 */
export function safeGoogleOAuthErrorDiagnostic(error: unknown): SafeGoogleOAuthErrorDiagnostic {
	if (!error || typeof error !== 'object') {
		return { name: typeof error === 'string' ? 'ProviderError' : 'UnknownError' };
	}

	const candidate = error as {
		name?: unknown;
		code?: unknown;
		status?: unknown;
		response?: { status?: unknown; data?: { error?: unknown } };
	};
	const name =
		typeof candidate.name === 'string' && SAFE_OAUTH_ERROR_NAMES.has(candidate.name)
			? candidate.name
			: 'ProviderError';
	const rawCode = candidate.code;
	const code =
		(typeof rawCode === 'number' && Number.isFinite(rawCode)) ||
		(typeof rawCode === 'string' && SAFE_OAUTH_ERROR_CODES.has(rawCode))
			? rawCode
			: undefined;
	const rawStatus = candidate.status ?? candidate.response?.status;
	const status =
		typeof rawStatus === 'number' && Number.isInteger(rawStatus) ? rawStatus : undefined;
	const rawProviderCode = candidate.response?.data?.error;
	const providerCode =
		typeof rawProviderCode === 'string' && SAFE_GOOGLE_PROVIDER_CODES.has(rawProviderCode)
			? rawProviderCode
			: undefined;

	return {
		name,
		...(code !== undefined ? { code } : {}),
		...(status !== undefined ? { status } : {}),
		...(providerCode !== undefined ? { providerCode } : {})
	};
}

function safeGoogleOAuthLogError(error: unknown, operation: string): Error {
	const diagnostic = safeGoogleOAuthErrorDiagnostic(error);
	const suffix = [diagnostic.providerCode, diagnostic.code, diagnostic.status]
		.filter((value) => value !== undefined)
		.join(':');
	return new Error(`${operation} failed${suffix ? ` (${suffix})` : ''}`);
}

export class GoogleOAuthService {
	private supabase: SupabaseClient;
	private errorLogger: ErrorLoggerService;
	private clientCache = new Map<string, { client: OAuth2Client; expires: number }>();
	private readonly clientId: string;
	private readonly clientSecret: string;
	private readonly protectedCleanupSupabase?: SupabaseClient;
	private readonly MAX_RETRIES = 3;
	private readonly agentAccess: boolean;
	private readonly RETRY_DELAY_MS = 1000;

	constructor(
		supabase: SupabaseClient,
		credentials?: GoogleOAuthCredentials,
		runtimeOptions: GoogleOAuthRuntimeOptions = {}
	) {
		this.supabase = supabase;
		this.agentAccess = runtimeOptions.agentAccess === true;
		this.errorLogger = ErrorLoggerService.getInstance(supabase);
		const resolvedCredentials = resolveGoogleOAuthCredentials(credentials);
		this.clientId = resolvedCredentials.clientId;
		this.clientSecret = resolvedCredentials.clientSecret;
		this.protectedCleanupSupabase = runtimeOptions.protectedCleanupSupabase;
	}

	private async quarantineInvalidGrant(userId: string): Promise<void> {
		this.clientCache.delete(userId);
		if (!this.protectedCleanupSupabase) return;
		// Google already rejected this grant; there is nothing left to revoke.
		await this.disconnectCalendar(userId, { revokeAtGoogle: false });
	}

	private requireClientId(): string {
		if (!this.clientId) {
			throw new GoogleOAuthConnectionError('Google OAuth client ID is not configured');
		}
		return this.clientId;
	}

	private requireClientSecret(): string {
		if (!this.clientSecret) {
			throw new GoogleOAuthConnectionError('Google OAuth client secret is not configured');
		}
		return this.clientSecret;
	}

	private createOAuth2Client(): OAuth2Client {
		return new OAuth2Client(this.requireClientId(), this.requireClientSecret());
	}

	private async upgradeStoredTokensIfNeeded(
		userId: string,
		tokens: { access_token?: string | null; refresh_token?: string | null },
		operation: string
	): Promise<void> {
		try {
			const encryptedPatch = buildEncryptedCalendarTokenPatch({
				...(typeof tokens.access_token === 'string'
					? { access_token: tokens.access_token }
					: {}),
				...('refresh_token' in tokens
					? { refresh_token: tokens.refresh_token ?? null }
					: {})
			});

			const { error } = await this.supabase
				.from('user_calendar_tokens')
				.update(encryptedPatch)
				.eq('user_id', userId);

			if (error) {
				throw error;
			}
		} catch (error) {
			console.error(
				'Failed to upgrade stored calendar tokens:',
				safeGoogleOAuthErrorDiagnostic(error)
			);
			await this.errorLogger.logDatabaseError(
				safeGoogleOAuthLogError(error, 'calendar token encryption upgrade'),
				'UPDATE',
				'user_calendar_tokens',
				userId,
				{
					operation,
					errorType: 'calendar_token_encryption_upgrade_failed'
				}
			);
		}
	}

	/**
	 * Retry API calls with exponential backoff
	 */
	private async retryWithBackoff<T>(
		fn: () => Promise<T>,
		retries = this.MAX_RETRIES
	): Promise<T> {
		try {
			return await fn();
		} catch (error: any) {
			// Check if error is retryable (network issues, rate limits)
			const isRetryable =
				error.code === 'ENOTFOUND' ||
				error.code === 'ETIMEDOUT' ||
				error.code === 'ECONNRESET' ||
				(error.response?.status >= 500 && error.response?.status < 600) ||
				error.response?.status === 429;

			if (retries > 0 && isRetryable) {
				const delay = this.RETRY_DELAY_MS * Math.pow(2, this.MAX_RETRIES - retries);
				await new Promise((resolve) => setTimeout(resolve, delay));
				return this.retryWithBackoff(fn, retries - 1);
			}
			throw error;
		}
	}

	/**
	 * Generate Google Calendar OAuth URL with comprehensive scopes
	 */
	static encodeCalendarState(state: CalendarAuthState, signingSecret: string): string {
		if (!signingSecret) {
			throw new GoogleOAuthConnectionError('Google OAuth client secret is not configured');
		}
		const payload = Buffer.from(JSON.stringify(state), 'utf-8').toString('base64url');
		const signature = createHmac('sha256', signingSecret).update(payload).digest('base64url');
		return `${payload}.${signature}`;
	}

	static decodeCalendarState(
		state: string | null,
		signingSecret: string,
		now = Date.now()
	): CalendarAuthState | null {
		if (!state) return null;

		try {
			const [payload, signature, extra] = state.split('.');
			if (!payload || !signature || extra || !signingSecret) return null;
			const expectedSignature = createHmac('sha256', signingSecret).update(payload).digest();
			const receivedSignature = Buffer.from(signature, 'base64url');
			if (
				receivedSignature.length !== expectedSignature.length ||
				!timingSafeEqual(receivedSignature, expectedSignature)
			) {
				return null;
			}

			const decoded = Buffer.from(payload, 'base64url').toString('utf-8');
			const parsed = JSON.parse(decoded);
			const issuedAt = typeof parsed?.issuedAt === 'number' ? parsed.issuedAt : NaN;
			const ageMs = now - issuedAt;
			if (
				parsed &&
				typeof parsed.userId === 'string' &&
				typeof parsed.nonce === 'string' &&
				parsed.nonce.length >= 32 &&
				Number.isFinite(issuedAt) &&
				ageMs >= -60_000 &&
				ageMs <= LEGACY_CALENDAR_STATE_TTL_MS
			) {
				return {
					userId: parsed.userId,
					redirectPath:
						typeof parsed.redirectPath === 'string' ? parsed.redirectPath : undefined,
					nonce: parsed.nonce,
					issuedAt
				};
			}
		} catch {
			return null;
		}

		return null;
	}

	verifyCalendarState(state: string | null, now = Date.now()): CalendarAuthState | null {
		return GoogleOAuthService.decodeCalendarState(state, this.requireClientSecret(), now);
	}

	generateCalendarAuthUrl(
		redirectUri: string,
		userId: string,
		options?: { redirectPath?: string }
	): string {
		const scopes = CALENDAR_REQUESTED_SCOPES.join(' ');

		const state: CalendarAuthState = {
			userId,
			redirectPath: options?.redirectPath,
			nonce: randomBytes(32).toString('base64url'),
			issuedAt: Date.now()
		};

		const params = new URLSearchParams({
			client_id: this.requireClientId(),
			response_type: 'code',
			scope: scopes,
			redirect_uri: redirectUri,
			state: GoogleOAuthService.encodeCalendarState(state, this.requireClientSecret()),
			access_type: 'offline',
			prompt: 'consent',
			include_granted_scopes: 'false'
		});

		return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
	}

	/**
	 * Get calendar connection status
	 */
	async getCalendarStatus(userId: string): Promise<CalendarStatus> {
		try {
			if (this.agentAccess) {
				const access = await createGoogleAgentOAuthService().status({
					userId,
					connectionId: userId,
					kind: 'calendar_legacy'
				});
				return { isConnected: access.configured && access.status === 'active' };
			}
			const { data: tokens, error } = await this.supabase
				.from('user_calendar_tokens')
				.select('access_token, refresh_token, updated_at, scope, google_email')
				.eq('user_id', userId)
				.single();

			if (error || !tokens) {
				return { isConnected: false };
			}

			const normalizedTokens = decodeStoredCalendarTokens(tokens);
			if (normalizedTokens.requiresEncryptionUpgrade) {
				await this.upgradeStoredTokensIfNeeded(
					userId,
					normalizedTokens,
					'getCalendarStatus'
				);
			}

			const isConnected = !!(normalizedTokens.access_token && normalizedTokens.refresh_token);

			return {
				isConnected,
				lastSync: normalizedTokens.updated_at,
				scope: normalizedTokens.scope,
				google_email: normalizedTokens.google_email
			};
		} catch (error) {
			console.error('Error checking calendar status:', safeGoogleOAuthErrorDiagnostic(error));
			await this.errorLogger.logDatabaseError(
				safeGoogleOAuthLogError(error, 'calendar status check'),
				'SELECT',
				'user_calendar_tokens',
				userId,
				{ operation: 'getCalendarStatus' }
			);
			return { isConnected: false };
		}
	}

	/**
	 * Safely get connection status without throwing errors
	 */
	async safeGetCalendarStatus(userId: string): Promise<CalendarStatus> {
		try {
			return await this.getCalendarStatus(userId);
		} catch (error) {
			console.error(
				'Safe calendar status check failed:',
				safeGoogleOAuthErrorDiagnostic(error)
			);
			return { isConnected: false };
		}
	}

	/**
	 * Get authenticated OAuth2 client with automatic token refresh
	 */
	async getAuthenticatedClient(userId: string): Promise<OAuth2Client> {
		if (this.agentAccess)
			return createGoogleAgentOAuthService().getCalendarClient(userId, userId, true);
		// Check cache first (cache for 10 minutes)
		const cached = this.clientCache.get(userId);
		if (cached && cached.expires > Date.now()) {
			return cached.client;
		}

		const tokens = await this.getTokens(userId);
		if (!tokens?.hasValidTokens) {
			throw new GoogleOAuthConnectionError(
				'No calendar connection found. Please connect your Google Calendar.',
				true
			);
		}

		// Create OAuth2 client
		const oauth2Client = this.createOAuth2Client();

		// Set credentials
		oauth2Client.setCredentials({
			access_token: tokens.access_token,
			refresh_token: tokens.refresh_token,
			expiry_date: tokens.expiry_date,
			token_type: tokens.token_type || 'Bearer',
			// Rows saved before scopes were recorded were granted the full legacy scope.
			scope: tokens.scope || GOOGLE_CALENDAR_LEGACY_FULL_SCOPE
		});

		// Set up automatic token refresh event listener
		oauth2Client.on('tokens', (newTokens) => {
			// Store the new tokens when they are refreshed
			if (newTokens.refresh_token || newTokens.access_token) {
				this.updateTokens(userId, newTokens).catch((error) => {
					console.error(
						'Failed to update tokens after refresh:',
						safeGoogleOAuthErrorDiagnostic(error)
					);
				});
			}
		});

		// Handle token refresh automatically
		if (tokens.needsRefresh) {
			try {
				const { credentials } = await oauth2Client.refreshAccessToken();
				await this.updateTokens(userId, credentials);
				oauth2Client.setCredentials(credentials);
			} catch (refreshError: any) {
				console.error(
					'Token refresh failed:',
					safeGoogleOAuthErrorDiagnostic(refreshError)
				);
				if (isPermanentGoogleGrantFailure(refreshError)) {
					try {
						await this.quarantineInvalidGrant(userId);
					} catch (disconnectError) {
						console.error(
							'Failed to quarantine expired calendar connection:',
							safeGoogleOAuthErrorDiagnostic(disconnectError)
						);
					}
				}
				await this.errorLogger.logAPIError(
					safeGoogleOAuthLogError(refreshError, 'calendar token refresh'),
					'https://oauth2.googleapis.com/token',
					'POST',
					userId,
					{
						operation: 'refreshAccessToken',
						errorType: 'oauth_token_refresh_failure',
						requiresReconnection: true
					}
				);
				throw new GoogleOAuthConnectionError(
					'Calendar authentication expired. Reconnect Google Calendar to resume sync.',
					true
				);
			}
		}

		// Set up automatic token refresh for future requests
		oauth2Client.on('tokens', async (newTokens) => {
			try {
				await this.updateTokens(userId, newTokens);
			} catch (updateError) {
				console.error(
					'Failed to update tokens in database:',
					safeGoogleOAuthErrorDiagnostic(updateError)
				);
				await this.errorLogger.logDatabaseError(
					safeGoogleOAuthLogError(updateError, 'refreshed token persistence'),
					'UPDATE',
					'user_calendar_tokens',
					userId,
					{
						operation: 'updateTokensAfterRefresh',
						hasRefreshToken: !!newTokens.refresh_token,
						hasAccessToken: !!newTokens.access_token
					}
				);
			}
		});

		// Cache the client for 10 minutes
		this.clientCache.set(userId, {
			client: oauth2Client,
			expires: Date.now() + 10 * 60 * 1000
		});

		return oauth2Client;
	}

	/**
	 * Get tokens from database with validation
	 */
	private async getTokens(userId: string): Promise<CalendarTokens | null> {
		try {
			const { data: tokens, error } = await this.supabase
				.from('user_calendar_tokens')
				.select('access_token, refresh_token, expiry_date, scope, updated_at, token_type')
				.eq('user_id', userId)
				.single();

			if (error || !tokens) {
				return null;
			}

			const normalizedTokens = decodeStoredCalendarTokens(tokens);
			if (normalizedTokens.requiresEncryptionUpgrade) {
				await this.upgradeStoredTokensIfNeeded(userId, normalizedTokens, 'getTokens');
			}

			const hasValidTokens = !!(
				normalizedTokens.access_token && normalizedTokens.refresh_token
			);
			const needsRefresh = normalizedTokens.expiry_date
				? normalizedTokens.expiry_date < Date.now() + 5 * 60 * 1000
				: false;

			return {
				...normalizedTokens,
				hasValidTokens,
				needsRefresh
			};
		} catch (error) {
			console.error('Error fetching calendar tokens:', safeGoogleOAuthErrorDiagnostic(error));
			await this.errorLogger.logDatabaseError(
				safeGoogleOAuthLogError(error, 'calendar token lookup'),
				'SELECT',
				'user_calendar_tokens',
				userId,
				{ operation: 'getTokens' }
			);
			return null;
		}
	}

	/**
	 * Update tokens in database
	 */
	private async updateTokens(userId: string, credentials: any): Promise<void> {
		const encryptedPatch = buildEncryptedCalendarTokenPatch({
			...(credentials.access_token !== undefined
				? { access_token: credentials.access_token ?? null }
				: {}),
			...(credentials.refresh_token !== undefined
				? { refresh_token: credentials.refresh_token ?? null }
				: {})
		});

		const { error } = await this.supabase
			.from('user_calendar_tokens')
			.update({
				...encryptedPatch,
				expiry_date: credentials.expiry_date || null,
				token_type: credentials.token_type || 'Bearer',
				scope: credentials.scope || undefined,
				updated_at: new Date().toISOString()
			})
			.eq('user_id', userId);

		if (error) {
			throw new Error('Failed to update tokens in database');
		}

		// Clear cache to force reload
		this.clientCache.delete(userId);
	}

	/**
	 * Refresh calendar tokens
	 */
	async refreshCalendarToken(
		userId: string,
		options: { autoRefresh?: boolean } = {}
	): Promise<TokenRefreshResult> {
		try {
			// Get current tokens
			const { data: tokens, error: fetchError } = await this.supabase
				.from('user_calendar_tokens')
				.select('*')
				.eq('user_id', userId)
				.single();

			if (fetchError || !tokens) {
				return {
					success: false,
					error: 'No calendar tokens found',
					requiresReconnect: true
				};
			}

			const normalizedTokens = decodeStoredCalendarTokens(tokens);
			if (normalizedTokens.requiresEncryptionUpgrade) {
				await this.upgradeStoredTokensIfNeeded(
					userId,
					normalizedTokens,
					'refreshCalendarToken'
				);
			}

			if (!normalizedTokens.refresh_token) {
				return {
					success: false,
					error: 'No refresh token available',
					requiresReconnect: true
				};
			}

			// Create OAuth2 client
			const oauth2Client = this.createOAuth2Client();

			// Set the refresh token
			oauth2Client.setCredentials({
				refresh_token: normalizedTokens.refresh_token
			});

			try {
				// Force refresh
				const { credentials } = await oauth2Client.refreshAccessToken();

				// Update database with new tokens
				const { error: updateError } = await this.supabase
					.from('user_calendar_tokens')
					.update({
						...buildEncryptedCalendarTokenPatch({
							access_token: credentials.access_token!,
							refresh_token:
								credentials.refresh_token || normalizedTokens.refresh_token
						}),
						expiry_date: credentials.expiry_date || null,
						token_type: credentials.token_type || 'Bearer',
						scope: credentials.scope || normalizedTokens.scope,
						updated_at: new Date().toISOString()
					})
					.eq('user_id', userId);

				if (updateError) {
					console.error(
						'Database update error:',
						safeGoogleOAuthErrorDiagnostic(updateError)
					);
					return {
						success: false,
						error: 'Failed to update tokens in database'
					};
				}

				// Log successful refresh if it's an auto-refresh
				if (options.autoRefresh) {
					console.log('Calendar tokens auto-refreshed successfully for user:', userId);
				}

				return { success: true };
			} catch (refreshError: any) {
				console.error('OAuth refresh error:', safeGoogleOAuthErrorDiagnostic(refreshError));

				// Handle specific OAuth errors
				const requiresReconnect =
					refreshError.message?.includes('invalid_grant') ||
					refreshError.message?.includes('Token has been expired or revoked') ||
					refreshError.message?.includes('invalid_client') ||
					refreshError.status === 400 ||
					refreshError.code === 400;

				await this.errorLogger.logAPIError(
					safeGoogleOAuthLogError(refreshError, 'calendar token refresh'),
					'https://oauth2.googleapis.com/token',
					'POST',
					userId,
					{
						operation: 'refreshCalendarToken',
						errorType: 'oauth_refresh_failure',
						requiresReconnection: requiresReconnect,
						isAutoRefresh: options.autoRefresh || false
					}
				);

				if (requiresReconnect) {
					if (isPermanentGoogleGrantFailure(refreshError)) {
						try {
							await this.quarantineInvalidGrant(userId);
						} catch (disconnectError) {
							console.error(
								'Failed to quarantine expired calendar connection:',
								safeGoogleOAuthErrorDiagnostic(disconnectError)
							);
						}
					}
					return {
						success: false,
						error: 'Calendar authorization has expired. Please reconnect your calendar.',
						requiresReconnect: true
					};
				}

				return {
					success: false,
					error: 'Failed to refresh calendar tokens'
				};
			}
		} catch (error: any) {
			console.error('Token refresh failed:', safeGoogleOAuthErrorDiagnostic(error));
			await this.errorLogger.logDatabaseError(
				safeGoogleOAuthLogError(error, 'calendar token refresh preparation'),
				'SELECT',
				'user_calendar_tokens',
				userId,
				{
					operation: 'refreshCalendarToken_outer',
					errorType: 'token_fetch_failure'
				}
			);
			return {
				success: false,
				error: 'Failed to refresh token'
			};
		}
	}

	/**
	 * Check if token needs refresh
	 */
	tokenNeedsRefresh(expiryDate: number | null): boolean {
		if (!expiryDate) return false;
		// Refresh if token expires in less than 5 minutes
		const fiveMinutesFromNow = Date.now() + 5 * 60 * 1000;
		return expiryDate < fiveMinutesFromNow;
	}

	/**
	 * Check if token is completely expired
	 */
	tokenIsExpired(expiryDate: number | null): boolean {
		if (!expiryDate) return false;
		return expiryDate < Date.now();
	}

	/**
	 * Auto-refresh calendar tokens for a user if needed
	 */
	async autoRefreshIfNeeded(userId: string): Promise<AutoRefreshResult> {
		try {
			// Get current tokens
			const { data: tokens, error: fetchError } = await this.supabase
				.from('user_calendar_tokens')
				.select('expiry_date, refresh_token')
				.eq('user_id', userId)
				.single();

			if (fetchError || !tokens) {
				return {
					refreshed: false,
					error: 'No calendar tokens found',
					requiresReconnect: true
				};
			}

			const normalizedTokens = decodeStoredCalendarTokens({
				...tokens,
				access_token: null
			});
			if (normalizedTokens.requiresEncryptionUpgrade) {
				await this.upgradeStoredTokensIfNeeded(
					userId,
					{
						refresh_token: normalizedTokens.refresh_token
					},
					'autoRefreshIfNeeded'
				);
			}

			// Check if refresh is needed
			if (!this.tokenNeedsRefresh(normalizedTokens.expiry_date)) {
				return { refreshed: false }; // No refresh needed
			}

			// Perform refresh
			const result = await this.refreshCalendarToken(userId, { autoRefresh: true });

			return {
				refreshed: result.success,
				error: result.error,
				requiresReconnect: result.requiresReconnect
			};
		} catch (error: any) {
			console.error('Auto-refresh check failed:', safeGoogleOAuthErrorDiagnostic(error));
			await this.errorLogger.logDatabaseError(
				safeGoogleOAuthLogError(error, 'calendar auto-refresh check'),
				'SELECT',
				'user_calendar_tokens',
				userId,
				{
					operation: 'autoRefreshIfNeeded',
					errorType: 'auto_refresh_check_failure'
				}
			);
			return {
				refreshed: false,
				error: 'Auto-refresh check failed'
			};
		}
	}

	/**
	 * Simple connection check - used by UI
	 */
	async hasValidConnection(userId: string): Promise<boolean> {
		try {
			if (this.agentAccess) {
				await this.getAuthenticatedClient(userId);
				return true;
			}
			const tokens = await this.getTokens(userId);
			if (!tokens?.hasValidTokens) {
				return false;
			}

			// If tokens are very expired, try a quick verification
			if (tokens.needsRefresh) {
				try {
					const oauth2Client = this.createOAuth2Client();

					oauth2Client.setCredentials({
						access_token: tokens.access_token,
						refresh_token: tokens.refresh_token,
						expiry_date: tokens.expiry_date
					});

					// Try to refresh
					await oauth2Client.refreshAccessToken();
					return true;
				} catch (error) {
					console.error(
						'Quick token verification failed:',
						safeGoogleOAuthErrorDiagnostic(error)
					);
					await this.errorLogger.logAPIError(
						safeGoogleOAuthLogError(error, 'calendar token verification'),
						'https://oauth2.googleapis.com/token',
						'POST',
						userId,
						{
							operation: 'hasValidConnection_quickVerification',
							errorType: 'token_verification_failure'
						}
					);
					// Tokens are invalid - connection is not valid
					return false;
				}
			}

			return true;
		} catch (error) {
			console.error(
				'Error checking calendar connection:',
				safeGoogleOAuthErrorDiagnostic(error)
			);
			await this.errorLogger.logDatabaseError(
				safeGoogleOAuthLogError(error, 'calendar connection check'),
				'SELECT',
				'user_calendar_tokens',
				userId,
				{ operation: 'hasValidConnection' }
			);
			return false;
		}
	}

	/**
	 * Disconnect calendar and clear tokens
	 */
	/**
	 * Best effort: end the grant at Google before the local tokens go, so a
	 * disconnect really stops BuildOS's access. Skipped while a migrated
	 * connection for the same Google account still relies on that grant.
	 */
	private async revokeLegacyCalendarGrant(
		cleanupSupabase: SupabaseClient,
		userId: string
	): Promise<void> {
		let timeout: ReturnType<typeof setTimeout> | undefined;
		try {
			const { data, error } = await cleanupSupabase
				.from('user_calendar_tokens')
				.select('access_token, refresh_token, google_user_id')
				.eq('user_id', userId)
				.maybeSingle();
			if (error || !data) return;

			if (data.google_user_id) {
				const { data: migrated, error: migratedError } = await cleanupSupabase
					.from('user_calendar_connections')
					.select('id')
					.eq('user_id', userId)
					.eq('provider', 'google_calendar')
					.eq('provider_account_id', data.google_user_id)
					.is('deleted_at', null)
					.limit(1)
					.maybeSingle();
				if (migratedError || migrated) return;
			}

			const tokens = decodeStoredCalendarTokens(data);
			const token = tokens.refresh_token || tokens.access_token;
			if (!token) return;

			await Promise.race([
				this.createOAuth2Client().revokeToken(token),
				new Promise((_, reject) => {
					timeout = setTimeout(
						() => reject(new Error('provider_timeout')),
						LEGACY_REVOKE_TIMEOUT_MS
					);
				})
			]);
		} catch (error) {
			console.warn(
				'Legacy calendar grant could not be revoked at Google:',
				safeGoogleOAuthErrorDiagnostic(error)
			);
		} finally {
			if (timeout) clearTimeout(timeout);
		}
	}

	async disconnectCalendar(
		userId: string,
		options: { revokeAtGoogle?: boolean } = {}
	): Promise<void> {
		const cleanupSupabase = this.protectedCleanupSupabase ?? this.supabase;
		try {
			const { error: channelError } = await cleanupSupabase
				.from('calendar_webhook_channels')
				.delete()
				.eq('user_id', userId)
				.is('calendar_source_id', null);
			if (channelError) throw channelError;
		} catch (error) {
			console.error(
				'Error removing legacy calendar webhook state:',
				safeGoogleOAuthErrorDiagnostic(error)
			);
			await this.errorLogger.logDatabaseError(
				safeGoogleOAuthLogError(error, 'legacy calendar webhook disconnect'),
				'DELETE',
				'calendar_webhook_channels',
				userId,
				{
					operation: 'disconnectCalendar',
					errorType: 'webhook_channel_deletion_failure'
				}
			);
			throw error;
		}

		if (options.revokeAtGoogle !== false) {
			await this.revokeLegacyCalendarGrant(cleanupSupabase, userId);
		}

		try {
			const { error: tokenError } = await cleanupSupabase
				.from('user_calendar_tokens')
				.delete()
				.eq('user_id', userId);
			if (tokenError) throw tokenError;
			this.clientCache.delete(userId);
		} catch (error) {
			console.error(
				'Error removing legacy calendar tokens:',
				safeGoogleOAuthErrorDiagnostic(error)
			);
			await this.errorLogger.logDatabaseError(
				safeGoogleOAuthLogError(error, 'legacy calendar token disconnect'),
				'DELETE',
				'user_calendar_tokens',
				userId,
				{
					operation: 'disconnectCalendar',
					errorType: 'token_deletion_failure'
				}
			);
			throw error;
		}
	}

	/**
	 * Exchange authorization code for tokens and save to database
	 */
	async exchangeCodeForTokens(
		code: string,
		redirectUri: string,
		userId: string,
		userEmail?: string
	): Promise<{ success: boolean; error?: string; errorCode?: 'scope_mismatch' }> {
		try {
			// Exchange code for tokens
			const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/x-www-form-urlencoded',
					Accept: 'application/json'
				},
				body: new URLSearchParams({
					client_id: this.requireClientId(),
					client_secret: this.requireClientSecret(),
					code,
					grant_type: 'authorization_code',
					redirect_uri: redirectUri
				})
			});

			if (!tokenResponse.ok) {
				console.error('Token exchange failed:', {
					status: tokenResponse.status
				});
				return { success: false, error: 'Token exchange failed' };
			}

			const tokens = await tokenResponse.json();

			if (!tokens.access_token) {
				return { success: false, error: 'No access token received' };
			}
			const scopeCheck = checkCalendarGrantScopes(tokens.scope);
			if (scopeCheck === 'unexpected') {
				return {
					success: false,
					error: 'Google returned an unexpected OAuth scope set. Please reconnect Google Calendar.'
				};
			}
			if (scopeCheck === 'missing') {
				return {
					success: false,
					errorCode: 'scope_mismatch',
					error: 'Google did not grant every Calendar permission BuildOS needs.'
				};
			}

			// Get user profile info
			const profile = await this.getUserProfile(
				tokens.access_token,
				tokens.id_token,
				userEmail
			);
			if (!profile) {
				return { success: false, error: 'Failed to get user profile' };
			}

			// Calculate expiry timestamp
			const expiryDate = tokens.expires_in ? Date.now() + tokens.expires_in * 1000 : null;

			// Google can omit refresh_token on repeat consent grants. Preserve an existing
			// refresh token instead of replacing it with null; first-time connects need one.
			const { data: existingToken } = await this.supabase
				.from('user_calendar_tokens')
				.select('id, refresh_token')
				.eq('user_id', userId)
				.single();
			const existingRefreshToken = existingToken?.refresh_token
				? decodeStoredCalendarTokens({
						access_token: null,
						refresh_token: existingToken.refresh_token
					}).refresh_token
				: null;
			const refreshToken = tokens.refresh_token || existingRefreshToken;

			if (!refreshToken) {
				return {
					success: false,
					error: 'No refresh token received from Google. Please reconnect Google Calendar.'
				};
			}

			// Save tokens to database
			const tokenData = {
				user_id: userId,
				...buildEncryptedCalendarTokenPatch({
					access_token: tokens.access_token,
					refresh_token: refreshToken
				}),
				expiry_date: expiryDate,
				google_user_id: profile.id,
				google_email: profile.email,
				scope: tokens.scope,
				token_type: tokens.token_type || 'Bearer',
				updated_at: new Date().toISOString()
			};

			if (existingToken) {
				const { error: dbError } = await this.supabase
					.from('user_calendar_tokens')
					.update(tokenData)
					.eq('user_id', userId);

				if (dbError) {
					console.error(
						'Database update error:',
						safeGoogleOAuthErrorDiagnostic(dbError)
					);
					return { success: false, error: 'Database error' };
				}
			} else {
				const { error: dbError } = await this.supabase
					.from('user_calendar_tokens')
					.insert(tokenData);

				if (dbError) {
					console.error(
						'Database insert error:',
						safeGoogleOAuthErrorDiagnostic(dbError)
					);
					return { success: false, error: 'Database error' };
				}
			}

			return { success: true };
		} catch (error: any) {
			console.error(
				'Error exchanging code for tokens:',
				safeGoogleOAuthErrorDiagnostic(error)
			);
			await this.errorLogger.logAPIError(
				safeGoogleOAuthLogError(error, 'OAuth code exchange'),
				'https://oauth2.googleapis.com/token',
				'POST',
				userId,
				{
					operation: 'exchangeCodeForTokens',
					errorType: 'oauth_code_exchange_failure',
					redirectUri,
					hasCode: !!code
				}
			);
			return { success: false, error: 'Unexpected OAuth exchange error' };
		}
	}

	/**
	 * Get user profile from Google APIs with fallbacks
	 */
	private async getUserProfile(
		accessToken: string,
		idToken?: string,
		fallbackEmail?: string
	): Promise<{ id: string; email: string; name?: string } | null> {
		// Method 1: Try userinfo v1 endpoint
		try {
			const response = await fetch('https://www.googleapis.com/oauth2/v1/userinfo?alt=json', {
				headers: {
					Authorization: `Bearer ${accessToken}`,
					Accept: 'application/json'
				}
			});

			if (response.ok) {
				const profile = await response.json();
				if (profile.id && profile.email) {
					return {
						id: profile.id,
						email: profile.email,
						name: profile.name
					};
				}
			}
		} catch (error) {
			console.warn('userinfo v1 failed:', safeGoogleOAuthErrorDiagnostic(error));
		}

		// Method 2: Try userinfo v2 endpoint
		try {
			const response = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
				headers: {
					Authorization: `Bearer ${accessToken}`,
					Accept: 'application/json'
				}
			});

			if (response.ok) {
				const profile = await response.json();
				if (profile.id && profile.email) {
					return {
						id: profile.id,
						email: profile.email,
						name: profile.name
					};
				}
			}
		} catch (error) {
			console.warn('userinfo v2 failed:', safeGoogleOAuthErrorDiagnostic(error));
		}

		// Method 3: Try to decode ID token
		if (idToken) {
			try {
				const parts = idToken.split('.');
				if (parts[1]) {
					const idTokenPayload = JSON.parse(atob(parts[1]));
					if (idTokenPayload.sub && idTokenPayload.email) {
						return {
							id: idTokenPayload.sub,
							email: idTokenPayload.email,
							name:
								idTokenPayload.name ||
								`${idTokenPayload.given_name || ''} ${idTokenPayload.family_name || ''}`.trim()
						};
					}
				}
			} catch (error) {
				console.warn('ID token decode failed:', safeGoogleOAuthErrorDiagnostic(error));
			}
		}

		// Method 4: Calendar API fallback
		try {
			const response = await fetch(
				// calendarList.get works under the narrow calendarlist.readonly grant;
				// calendars.get on the primary calendar does not.
				'https://www.googleapis.com/calendar/v3/users/me/calendarList/primary',
				{
					headers: {
						Authorization: `Bearer ${accessToken}`,
						Accept: 'application/json'
					}
				}
			);

			if (response.ok) {
				const calendarInfo = await response.json();
				if (calendarInfo.id) {
					return {
						id: calendarInfo.id,
						email: calendarInfo.id,
						name: calendarInfo.summary || 'Google Calendar User'
					};
				}
			}
		} catch (error) {
			console.warn('Calendar fallback failed:', safeGoogleOAuthErrorDiagnostic(error));
		}

		// Last resort: Use fallback email
		if (fallbackEmail) {
			return {
				id: fallbackEmail,
				email: fallbackEmail,
				name: 'Google Calendar User'
			};
		}

		// All methods failed - log error
		await this.errorLogger.logAPIError(
			new Error('Failed to fetch user profile from all Google API methods'),
			'https://www.googleapis.com/oauth2/v1/userinfo',
			'GET',
			undefined,
			{
				operation: 'getUserProfile',
				errorType: 'profile_fetch_complete_failure',
				attemptedMethods: ['userinfo_v1', 'userinfo_v2', 'id_token_decode', 'calendar_api'],
				hasFallbackEmail: !!fallbackEmail,
				hasIdToken: !!idToken
			}
		);

		return null;
	}
}
