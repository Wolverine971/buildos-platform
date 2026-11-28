// apps/web/src/lib/services/calendar-webhook-service.ts
import { calendar as googleCalendar, calendar_v3 } from '@googleapis/calendar';
import type { SupabaseClient } from '@supabase/supabase-js';
import { GoogleOAuthService, isGoogleOAuthReconnectError } from './google-oauth-service';
import { ScheduledSmsUpdateService } from './scheduledSmsUpdate.service';
import { ErrorLoggerService } from './errorLogger.service';
import * as crypto from 'crypto';
import { fromZonedTime } from 'date-fns-tz';
import { GoogleCalendarConnectionService } from '$lib/server/google-calendar-connection.service';
import {
	GoogleCalendarTargetService,
	type CalendarTarget
} from '$lib/server/google-calendar-target.service';
import {
	ingestProjectCalendarChanges,
	type CalendarIngestEventWriter,
	type CalendarIngestOrigin
} from '@buildos/shared-agent-ops/calendar/calendar-change-ingest';
import { ensureActorId } from '@buildos/shared-agent-ops/ontology/ontology-projects.service';
import { OntoEventSyncService } from '$lib/services/ontology/onto-event-sync.service';

/** Days of upcoming events copied in when a project calendar is first watched. */
const PROJECT_CALENDAR_BACKFILL_DAYS = 90;
/** Google drops some push notifications; a channel this quiet gets a catch-up sync. */
const SWEEP_QUIET_HOURS = 6;
// PostgREST puts .in() values in the URL. Leave room for the path and identity
// filters below an 8 KB request line, including long imported Google event IDs.
const EVENT_BATCH_MAX_ID_BYTES = 6000;
const EVENT_BATCH_MAX_COUNT = 100;

function isExpiredSyncToken(error: any): boolean {
	return (
		Number(error?.code) === 410 ||
		error?.response?.status === 410 ||
		error?.response?.data?.error?.code === 410 ||
		error?.errors?.some((entry: { reason?: string }) => entry.reason === 'syncTokenExpired') ===
			true
	);
}

export interface WebhookChannel {
	id: string;
	user_id: string;
	channel_id: string;
	resource_id: string;
	calendar_id: string;
	calendar_source_id: string | null;
	expiration: number;
	sync_token: string | null;
	webhook_token: string;
}

interface BatchUpdates {
	/** Patches to existing task_calendar_events rows, keyed by row `id`. */
	taskEventUpdates: any[];
	/** Complete new task_calendar_events rows (recurring-instance exceptions). */
	taskEventInserts: any[];
	taskUpdates: any[];
	/** Row id plus the Google event id, so SMS reminders can be matched. */
	deletions: Array<{ id: string; calendar_event_id: string }>;
	timeBlockUpdates: any[];
	timeBlockDeletions: string[];
}

interface BatchProcessResult {
	processedCount: number;
	/** True when a read or write failed, so the sync cursor must not advance. */
	incomplete: boolean;
}

/**
 * All-day Google events carry a bare `date`; read it as midnight in the user's
 * timezone rather than UTC midnight (which lands on the previous evening for
 * users west of UTC).
 */
function parseGoogleEventTime(
	value: calendar_v3.Schema$EventDateTime | undefined,
	timeZone: string
): Date | null {
	if (value?.dateTime) return new Date(value.dateTime);
	if (!value?.date) return null;
	try {
		const zoned = fromZonedTime(`${value.date}T00:00:00`, timeZone);
		if (!Number.isNaN(zoned.getTime())) return zoned;
	} catch {
		// Invalid timezone: fall through to UTC.
	}
	return new Date(`${value.date}T00:00:00Z`);
}

interface RetryConfig {
	maxRetries: number;
	initialDelay: number;
	maxDelay: number;
	factor: number;
}

type CalendarApi = Pick<calendar_v3.Calendar, 'events' | 'channels'>;

type CalendarWebhookServiceOptions = {
	legacyOAuthService?: Pick<GoogleOAuthService, 'getAuthenticatedClient'>;
	/**
	 * Client allowed to quarantine a revoked legacy grant (delete its tokens and
	 * channel). Defaults to the service's own client: every caller constructs
	 * this service with the service-role client.
	 */
	protectedCleanupSupabase?: SupabaseClient;
	connectionService?: Pick<GoogleCalendarConnectionService, 'getAuthenticatedClient'>;
	targetService?: Pick<GoogleCalendarTargetService, 'resolveExplicitSource'>;
	createCalendarApi?: (auth: unknown) => CalendarApi;
	/** Event writer for project calendar ingest (tasker 154). Tests inject a fake. */
	createIngestWriter?: () => CalendarIngestEventWriter;
};

type CalendarRuntime = {
	calendar: CalendarApi;
	providerCalendarId: string;
	calendarSourceId: string | null;
	target: CalendarTarget | null;
};

export class CalendarWebhookService {
	private supabase: SupabaseClient;
	private errorLogger: ErrorLoggerService;
	private oAuthService: Pick<GoogleOAuthService, 'getAuthenticatedClient'>;
	private smsUpdateService: ScheduledSmsUpdateService;
	private connectionService: Pick<GoogleCalendarConnectionService, 'getAuthenticatedClient'>;
	private targetService: Pick<GoogleCalendarTargetService, 'resolveExplicitSource'>;
	private createCalendarApi: (auth: unknown) => CalendarApi;
	private createIngestWriter: () => CalendarIngestEventWriter;
	private readonly retryConfig: RetryConfig = {
		maxRetries: 5,
		initialDelay: 1000, // 1 second
		maxDelay: 60000, // 60 seconds
		factor: 2 // exponential factor
	};

	constructor(supabase: SupabaseClient, options: CalendarWebhookServiceOptions = {}) {
		this.supabase = supabase;
		this.errorLogger = ErrorLoggerService.getInstance(supabase);
		this.oAuthService =
			options.legacyOAuthService ??
			new GoogleOAuthService(supabase, undefined, {
				protectedCleanupSupabase: options.protectedCleanupSupabase ?? supabase
			});
		this.smsUpdateService = new ScheduledSmsUpdateService(supabase);
		this.connectionService =
			options.connectionService ?? new GoogleCalendarConnectionService(supabase as any);
		this.targetService =
			options.targetService ?? new GoogleCalendarTargetService(supabase as any);
		this.createCalendarApi =
			options.createCalendarApi ??
			((auth) => googleCalendar({ version: 'v3', auth: auth as any }));
		this.createIngestWriter =
			options.createIngestWriter ?? (() => new OntoEventSyncService(supabase as any));
	}

	/**
	 * Tasker 154: apply changes on a project calendar to its BuildOS events. Never throws:
	 * the legacy task/time-block sync and the sync cursor must not depend on it.
	 */
	private async ingestProjectChanges(params: {
		userId: string;
		calendarId: string;
		calendarSourceId: string | null | undefined;
		events: calendar_v3.Schema$Event[];
		origin: CalendarIngestOrigin;
		fullListing: boolean;
		timezone: string | null | undefined;
	}): Promise<void> {
		if (!params.events.length) return;
		try {
			const result = await ingestProjectCalendarChanges({
				supabase: this.supabase as any,
				writer: this.createIngestWriter(),
				userId: params.userId,
				providerCalendarId: params.calendarId,
				calendarSourceId: params.calendarSourceId ?? null,
				events: params.events,
				origin: params.origin,
				fullListing: params.fullListing,
				userTimezone: params.timezone ?? null,
				resolveActorId: (userId) => ensureActorId(this.supabase as any, userId)
			});
			if (!result.notProjectCalendar) {
				console.log('[INGEST] Project calendar changes:', {
					userId: params.userId,
					origin: params.origin,
					applied: result.applied,
					skipped: result.skipped,
					failed: result.failed
				});
			}
		} catch (error) {
			await this.errorLogger.logCalendarError(
				error,
				'sync',
				params.calendarId,
				params.userId,
				{
					operation: 'ingestProjectCalendarChanges',
					errorType: 'calendar_project_ingest_failure',
					calendarId: params.calendarId,
					origin: params.origin
				}
			);
		}
	}

	private async resolveCalendarRuntime(
		userId: string,
		calendarId: string,
		calendarSourceId?: string | null
	): Promise<CalendarRuntime> {
		if (!calendarSourceId) {
			const auth = await this.oAuthService.getAuthenticatedClient(userId);
			return {
				calendar: this.createCalendarApi(auth),
				providerCalendarId: calendarId,
				calendarSourceId: null,
				target: null
			};
		}

		const target = await this.targetService.resolveExplicitSource(
			userId,
			calendarSourceId,
			'sync'
		);
		const auth = await this.connectionService.getAuthenticatedClient(
			userId,
			target.connectionId
		);
		return {
			calendar: this.createCalendarApi(auth),
			providerCalendarId: target.providerCalendarId,
			calendarSourceId: target.calendarSourceId,
			target
		};
	}

	private channelIdentityQuery(
		query: any,
		userId: string,
		calendarId: string,
		calendarSourceId?: string | null
	): any {
		const owned = query.eq('user_id', userId);
		return calendarSourceId
			? owned.eq('calendar_source_id', calendarSourceId)
			: owned.is('calendar_source_id', null).eq('calendar_id', calendarId);
	}

	private eventIdentityQuery(query: any, calendarSourceId?: string | null): any {
		return calendarSourceId
			? query.eq('calendar_source_id', calendarSourceId)
			: query.is('calendar_source_id', null);
	}

	/**
	 * task_calendar_events.task_id is written by the user, so it does not prove the
	 * user may edit that task. Returns the task's props only when the calendar's
	 * user can still write the task's project.
	 */
	private async loadWritableOntoTask(
		userId: string,
		taskId: string,
		projectAccessCache: Map<string, boolean> = new Map()
	): Promise<{ props: Record<string, unknown> } | null> {
		const { data: task, error } = await this.supabase
			.from('onto_tasks')
			.select('project_id, props')
			.eq('id', taskId)
			.is('deleted_at', null)
			.maybeSingle();
		if (error) throw error;
		if (!task?.project_id) return null;

		let allowed = projectAccessCache.get(task.project_id);
		if (allowed === undefined) {
			allowed = await this.userCanWriteProject(userId, task.project_id);
			projectAccessCache.set(task.project_id, allowed);
		}
		if (!allowed) return null;
		return { props: (task.props as Record<string, unknown> | null) ?? {} };
	}

	private async userCanWriteProject(userId: string, projectId: string): Promise<boolean> {
		const { data: actor, error: actorError } = await this.supabase
			.from('onto_actors')
			.select('id')
			.eq('user_id', userId)
			.maybeSingle();
		if (actorError) throw actorError;
		if (!actor?.id) return false;

		const { data, error } = await this.supabase.rpc('actor_has_project_member_access', {
			p_actor_id: actor.id,
			p_project_id: projectId,
			p_required_access: 'write'
		});
		if (error) throw error;
		return data === true;
	}

	private tokensMatch(expected: string, received: string): boolean {
		const expectedBytes = Buffer.from(expected);
		const receivedBytes = Buffer.from(received);
		return (
			expectedBytes.length === receivedBytes.length &&
			crypto.timingSafeEqual(expectedBytes, receivedBytes)
		);
	}

	/**
	 * Execute with exponential backoff for rate limiting
	 */
	private async executeWithBackoff<T>(fn: () => Promise<T>, retryCount = 0): Promise<T> {
		try {
			return await fn();
		} catch (error: any) {
			// Check if it's a rate limit error (429) or quota exceeded (403)
			const isRateLimited =
				error.code === 429 ||
				(error.code === 403 && error.message?.toLowerCase().includes('quota'));

			if (!isRateLimited || retryCount >= this.retryConfig.maxRetries) {
				throw error;
			}

			// Calculate delay with exponential backoff and jitter
			const baseDelay = Math.min(
				this.retryConfig.initialDelay * Math.pow(this.retryConfig.factor, retryCount),
				this.retryConfig.maxDelay
			);
			// Add jitter (random 0-25% additional delay)
			const jitter = baseDelay * Math.random() * 0.25;
			const delay = Math.floor(baseDelay + jitter);

			console.log(
				`[BACKOFF] Rate limited, retrying in ${delay}ms (attempt ${retryCount + 1}/${this.retryConfig.maxRetries})`
			);

			await new Promise((resolve) => setTimeout(resolve, delay));
			return this.executeWithBackoff(fn, retryCount + 1);
		}
	}

	/**
	 * Register a webhook for a user's calendar
	 */
	async registerWebhook(
		userId: string,
		webhookUrl: string,
		calendarId: string = 'primary',
		calendarSourceId?: string | null
	): Promise<{ success: boolean; error?: string }> {
		let runtime: CalendarRuntime | null = null;
		let channelId: string | null = null;
		let resourceId: string | null = null;
		try {
			runtime = await this.resolveCalendarRuntime(userId, calendarId, calendarSourceId);
			const calendar = runtime.calendar;
			const providerCalendarId = runtime.providerCalendarId;
			const existingResult = await this.channelIdentityQuery(
				this.supabase.from('calendar_webhook_channels').select('*'),
				userId,
				providerCalendarId,
				runtime.calendarSourceId
			).maybeSingle();
			if (existingResult.error) throw existingResult.error;
			const previousChannel = (existingResult.data as WebhookChannel | null) ?? null;

			// Generate unique channel ID and security token
			channelId = `calendar-${crypto.randomUUID()}`;
			const webhookToken = crypto.randomBytes(32).toString('hex');

			// Set expiration to 7 days from now (max allowed is 30 days)
			const expiration = Date.now() + 7 * 24 * 60 * 60 * 1000;

			// Register the webhook with Google
			const response = await calendar.events.watch({
				calendarId: providerCalendarId,
				requestBody: {
					id: channelId,
					type: 'web_hook',
					address: webhookUrl,
					token: webhookToken,
					expiration: expiration.toString(),
					params: {
						ttl: '604800' // 7 days in seconds
					}
				}
			});

			if (!response.data.resourceId) {
				throw new Error('No resource ID returned from Google');
			}
			resourceId = response.data.resourceId;

			// Store webhook channel info in database
			const channelPayload = {
				user_id: userId,
				channel_id: channelId,
				resource_id: resourceId,
				calendar_id: providerCalendarId,
				calendar_source_id: runtime.calendarSourceId,
				expiration: response.data.expiration
					? parseInt(response.data.expiration)
					: expiration,
				webhook_token: webhookToken,
				// A channel rotation does not invalidate Google's incremental event cursor.
				sync_token: previousChannel?.sync_token ?? null,
				updated_at: new Date().toISOString()
			};

			// Both identities use select/update-or-insert instead of an ON CONFLICT target. The
			// database deliberately has two partial unique indexes: source identity for new rows and
			// (user, calendar) identity only for compatibility rows. Postgres cannot infer either
			// partial index from the legacy onConflict column list.
			const writeResult = previousChannel
				? await this.supabase
						.from('calendar_webhook_channels')
						.update(channelPayload)
						.eq('id', previousChannel.id)
				: await this.supabase.from('calendar_webhook_channels').insert(channelPayload);
			const dbError = writeResult.error;

			if (dbError) {
				console.error('Failed to store webhook channel:', dbError);
				throw new Error('Failed to store webhook registration');
			}

			if (previousChannel) {
				try {
					await calendar.channels.stop({
						requestBody: {
							id: previousChannel.channel_id,
							resourceId: previousChannel.resource_id
						}
					});
				} catch {
					// The prior channel expires naturally; the newly persisted channel is authoritative.
				}
			}

			// Only a brand-new channel needs a cursor seed. Rotations preserve the cursor above.
			if (!previousChannel) {
				await this.performInitialSync(userId, providerCalendarId, runtime.calendarSourceId);
			}

			console.log(`Webhook registered for user ${userId}:`, {
				channelId,
				resourceId,
				calendarSourceId: runtime.calendarSourceId,
				expiration: new Date(expiration).toISOString()
			});

			return { success: true };
		} catch (error: any) {
			if (runtime && channelId && resourceId) {
				try {
					await runtime.calendar.channels.stop({
						requestBody: { id: channelId, resourceId }
					});
				} catch {
					// Best-effort compensation; Google will expire an unpersisted channel automatically.
				}
			}
			console.error('Failed to register webhook:', error);
			if (!isGoogleOAuthReconnectError(error)) {
				await this.errorLogger.logAPIError(
					error,
					'https://www.googleapis.com/calendar/v3/events/watch',
					'POST',
					userId,
					{
						operation: 'registerWebhook',
						errorType: 'calendar_webhook_registration_failure',
						calendarId: runtime?.providerCalendarId ?? calendarId,
						calendarSourceId: runtime?.calendarSourceId ?? calendarSourceId ?? null,
						webhookUrl,
						hasAuth: !!error.message?.includes('authentication')
					}
				);
			}
			return {
				success: false,
				error: error.message || 'Failed to register webhook'
			};
		}
	}

	/**
	 * Perform initial sync to get sync token
	 */
	private async performInitialSync(
		userId: string,
		calendarId: string,
		calendarSourceId?: string | null
	): Promise<void> {
		try {
			const runtime = await this.resolveCalendarRuntime(userId, calendarId, calendarSourceId);
			let pageToken: string | undefined;
			let nextSyncToken: string | undefined;
			do {
				const response = await this.executeWithBackoff(() =>
					runtime.calendar.events.list({
						calendarId: runtime.providerCalendarId,
						maxResults: 2500,
						showDeleted: true,
						pageToken
					})
				);
				pageToken = response.data.nextPageToken ?? undefined;
				nextSyncToken = response.data.nextSyncToken ?? nextSyncToken;
			} while (pageToken);

			if (nextSyncToken) {
				await this.channelIdentityQuery(
					this.supabase.from('calendar_webhook_channels').update({
						sync_token: nextSyncToken,
						updated_at: new Date().toISOString()
					}),
					userId,
					runtime.providerCalendarId,
					runtime.calendarSourceId
				);
			}
		} catch (error) {
			console.error('Initial sync failed:', error);
			await this.errorLogger.logAPIError(
				error,
				'https://www.googleapis.com/calendar/v3/calendars/events',
				'GET',
				userId,
				{
					operation: 'performInitialSync',
					errorType: 'calendar_initial_sync_failure',
					calendarId
				}
			);
		}
	}

	/**
	 * Perform full resync when sync token expires
	 * This fetches recent changes and processes them
	 */
	private async performFullResync(
		userId: string,
		calendarId: string,
		calendarSourceId?: string | null
	): Promise<number> {
		console.log('[RESYNC] Starting full resync for user:', {
			userId,
			calendarId,
			timestamp: new Date().toISOString()
		});

		try {
			const runtime = await this.resolveCalendarRuntime(userId, calendarId, calendarSourceId);
			const calendar = runtime.calendar;
			calendarId = runtime.providerCalendarId;
			calendarSourceId = runtime.calendarSourceId;

			// Get user creation date to determine the earliest relevant event
			const { data: userData } = await this.supabase
				.from('users')
				.select('created_at, timezone')
				.eq('id', userId)
				.single();

			const userCreatedAt = userData?.created_at ? new Date(userData.created_at) : null;

			const timeMin = userCreatedAt;

			console.log('[RESYNC] Fetching events:', {
				timeMin: timeMin?.toISOString(),
				userCreatedAt: userCreatedAt?.toISOString() || 'unknown',
				currentTime: new Date().toISOString()
			});

			let allEvents: calendar_v3.Schema$Event[] = [];
			let pageToken: string | undefined;
			let newSyncToken: string | undefined;
			let pageCount = 0;

			// Keep the same recurring-series representation as incremental sync. Expanding
			// unbounded series here can fetch decades of instances and omit their masters.
			do {
				pageCount++;
				console.log(`[RESYNC] Fetching page ${pageCount} of events...`);

				// Execute with rate limiting protection
				const response = await this.executeWithBackoff(() =>
					calendar.events.list({
						calendarId: calendarId,
						timeMin: timeMin?.toISOString(),
						maxResults: 100,
						showDeleted: true,
						singleEvents: false,
						pageToken: pageToken
					})
				);

				console.log(`[RESYNC] Page ${pageCount} response:`, {
					itemsCount: response.data.items?.length || 0,
					hasNextPage: !!response.data.nextPageToken
				});

				if (response.data.items && Array.isArray(response.data.items)) {
					allEvents = allEvents.concat(response.data.items);
					console.log(`[RESYNC] Total events so far: ${allEvents.length}`);
				}

				pageToken = response.data.nextPageToken || undefined;
				newSyncToken = response.data.nextSyncToken || newSyncToken;
			} while (pageToken);

			console.log(
				`[RESYNC] Finished fetching events: ${allEvents.length} total events found`
			);

			console.log('[RESYNC] New sync token obtained:', Boolean(newSyncToken));

			// Process batch of events that might be linked to our tasks
			console.log('[RESYNC] Processing events to find task-related changes...');

			// Use batch processing for better performance
			const { processedCount, incomplete } = await this.processBatchEventChanges(
				userId,
				allEvents,
				calendarId,
				calendarSourceId,
				userData?.timezone
			);
			await this.ingestProjectChanges({
				userId,
				calendarId,
				calendarSourceId,
				events: allEvents,
				origin: 'sweep',
				fullListing: true,
				timezone: userData?.timezone
			});
			const skippedCount = allEvents.length - processedCount;

			console.log('[RESYNC] Processing complete:', {
				totalEvents: allEvents.length,
				processedCount,
				skippedCount
			});

			// Update with the new sync token
			if (incomplete) {
				console.error(
					'[RESYNC] Some calendar changes failed to apply; not storing the new sync token so they are retried'
				);
			} else if (newSyncToken) {
				console.log('[RESYNC] Updating database with new sync token...');
				const { error: updateError } = await this.channelIdentityQuery(
					this.supabase.from('calendar_webhook_channels').update({
						sync_token: newSyncToken,
						updated_at: new Date().toISOString()
					}),
					userId,
					calendarId,
					calendarSourceId
				);

				if (updateError) {
					console.error('[RESYNC] Failed to update sync token in database:', updateError);
				} else {
					console.log(`[RESYNC] SUCCESS - Full resync completed for user ${userId}:`, {
						processedEvents: processedCount,
						newSyncTokenStored: true,
						timestamp: new Date().toISOString()
					});
				}
			} else {
				console.error('[RESYNC] ERROR - Failed to get new sync token during full resync');
			}

			return processedCount;
		} catch (error: any) {
			console.error('[RESYNC] CRITICAL ERROR - Full resync failed:', {
				userId,
				calendarId,
				errorCode: error.code,
				errorMessage: error.message,
				errorDetails: error
			});

			// Clear the sync token to force a fresh start next time
			console.log('[RESYNC] Clearing sync token due to error...');

			// Log to error tracking
			await this.errorLogger.logCalendarError(error, 'sync', calendarId, userId, {
				calendarId,
				operation: 'performFullResync',
				errorType: 'calendar_full_resync_failure',
				errorCode: error.code,
				reason: error.message
			});

			await this.channelIdentityQuery(
				this.supabase.from('calendar_webhook_channels').update({
					sync_token: null,
					updated_at: new Date().toISOString()
				}),
				userId,
				calendarId,
				calendarSourceId
			);

			throw error;
		}
	}

	/**
	 * Handle incoming webhook notification
	 */
	async handleWebhookNotification(
		channelId: string,
		resourceId: string,
		token: string,
		headers: Record<string, string>
	): Promise<{ success: boolean; processed: number; error?: string }> {
		console.log('[WEBHOOK] Received notification:', {
			channelId,
			resourceId,
			tokenPresent: Boolean(token),
			headers: {
				'x-goog-resource-state': headers['x-goog-resource-state'],
				'x-goog-message-number': headers['x-goog-message-number'],
				'x-goog-resource-id': headers['x-goog-resource-id'],
				'x-goog-channel-id': headers['x-goog-channel-id']
			}
		});

		try {
			// Verify webhook channel exists and token matches
			console.log('[WEBHOOK] Looking up channel in database...');
			const { data: channel, error } = await this.supabase
				.from('calendar_webhook_channels')
				.select('*')
				.eq('channel_id', channelId)
				.eq('resource_id', resourceId)
				.single();

			if (error || !channel) {
				console.error('[WEBHOOK] Channel lookup failed:', {
					error,
					channelId,
					resourceId,
					channelFound: !!channel
				});
				return { success: false, processed: 0, error: 'Channel not found' };
			}

			console.log('[WEBHOOK] Channel found:', {
				userId: channel.user_id,
				calendarId: channel.calendar_id,
				calendarSourceId: channel.calendar_source_id,
				expiration: new Date(channel.expiration).toISOString(),
				hasToken: !!channel.webhook_token,
				hasSyncToken: !!channel.sync_token
			});

			// Verify security token
			if (!this.tokensMatch(channel.webhook_token, token)) {
				console.error('[WEBHOOK] Token mismatch:', {
					expectedTokenPresent: Boolean(channel.webhook_token),
					receivedTokenPresent: Boolean(token)
				});
				return { success: false, processed: 0, error: 'Invalid token' };
			}

			// Check if this is just a sync notification (Google sends these periodically)
			const resourceState = headers['x-goog-resource-state'];
			if (resourceState === 'sync') {
				console.log('[WEBHOOK] Sync notification received (no changes), ignoring');
				return { success: true, processed: 0 };
			}

			console.log('[WEBHOOK] Processing changes notification:', {
				resourceState,
				messageNumber: headers['x-goog-message-number']
			});

			// Log the notification details for debugging
			console.log(
				`[WEBHOOK] Starting sync for user ${channel.user_id}, calendar ${channel.calendar_id}`
			);

			// Process the changes with better error handling
			let processed = 0;
			try {
				processed = await this.syncCalendarChanges(
					channel.user_id,
					channel.calendar_id,
					channel.sync_token,
					false,
					channel.calendar_source_id
				);
			} catch (syncError: any) {
				console.error(`[WEBHOOK] Sync error for user ${channel.user_id}:`, {
					errorCode: syncError.code,
					errorMessage: syncError.message,
					errorDetails: syncError
				});

				// Log the sync error
				await this.errorLogger.logCalendarError(
					syncError,
					'sync',
					channel.calendar_id,
					channel.user_id,
					{
						operation: 'handleWebhookNotification_syncCalendarChanges',
						errorType: 'calendar_webhook_sync_failure',
						calendarId: channel.calendar_id,
						channelId: channel.channel_id,
						resourceState,
						syncToken: channel.sync_token ? 'present' : 'null',
						processedCount: processed,
						isAuthError:
							syncError.code === 401 || syncError.message?.includes('unauthorized')
					}
				);

				// If it's an auth error, we might need to refresh tokens
				if (syncError.code === 401 || syncError.message?.includes('unauthorized')) {
					console.error('[WEBHOOK] Authentication failure detected');
					return {
						success: false,
						processed: 0,
						error: 'Authentication failed - user may need to reauthorize'
					};
				}

				// For other errors, still return partial success if we processed some events
				if (processed > 0) {
					console.log(
						`[WEBHOOK] Partial success: processed ${processed} events before error`
					);
					return {
						success: true,
						processed,
						error: `Partial sync - processed ${processed} events before error`
					};
				}

				throw syncError;
			}

			console.log(
				`[WEBHOOK] Successfully completed: processed ${processed} calendar changes`
			);
			return { success: true, processed };
		} catch (error: any) {
			console.error('[WEBHOOK] Unhandled error:', {
				errorMessage: error.message,
				errorStack: error.stack,
				errorDetails: error
			});

			// Log unhandled webhook error
			await this.errorLogger.logAPIError(error, '/api/webhooks/calendar', 'POST', undefined, {
				operation: 'handleWebhookNotification',
				errorType: 'calendar_webhook_unhandled_error',
				channelId,
				resourceId
			});

			return {
				success: false,
				processed: 0,
				error: error.message || 'Unknown error'
			};
		}
	}

	/**
	 * Sync calendar changes using sync token
	 */
	private async syncCalendarChanges(
		userId: string,
		calendarId: string,
		syncToken: string | null,
		isRetry: boolean = false,
		calendarSourceId?: string | null,
		origin: CalendarIngestOrigin = 'live'
	): Promise<number> {
		// Validate inputs
		if (!userId || typeof userId !== 'string') {
			console.error('[SYNC] Invalid userId provided:', userId);
			throw new Error('Invalid userId for sync operation');
		}

		if (!calendarId || typeof calendarId !== 'string') {
			console.error('[SYNC] Invalid calendarId provided:', calendarId);
			throw new Error('Invalid calendarId for sync operation');
		}

		console.log(`[SYNC] Starting syncCalendarChanges for user ${userId}`, {
			calendarId,
			syncTokenPresent: Boolean(syncToken),
			syncTokenLength: syncToken?.length || 0,
			isRetry
		});

		try {
			const runtime = await this.resolveCalendarRuntime(userId, calendarId, calendarSourceId);
			const calendar = runtime.calendar;
			calendarId = runtime.providerCalendarId;
			calendarSourceId = runtime.calendarSourceId;

			// Get user creation date to filter out old events
			const { data: userData } = await this.supabase
				.from('users')
				.select('created_at, timezone')
				.eq('id', userId)
				.single();

			const userCreatedAt = userData?.created_at ? new Date(userData.created_at) : null;
			console.log(`[SYNC] User created at: ${userCreatedAt?.toISOString() || 'unknown'}`);

			let pageToken: string | null | undefined;
			let allChanges: calendar_v3.Schema$Event[] = [];
			let newSyncToken: string | undefined;
			let requestCount = 0;
			const maxRequests = 50; // Prevent infinite loops

			// Fetch all changes since last sync
			do {
				requestCount++;
				if (requestCount > maxRequests) {
					console.error('[SYNC] Maximum request limit reached, aborting sync');
					throw new Error('Too many pages in sync response');
				}

				console.log(`[SYNC] Making calendar.events.list request #${requestCount}`, {
					calendarId,
					hasSyncOrPageToken: Boolean(pageToken),
					showDeleted: true,
					maxResults: 100,
					timeMin: userCreatedAt?.toISOString() || undefined
				});

				let response;
				try {
					const listParams: calendar_v3.Params$Resource$Events$List = {
						calendarId: calendarId,
						showDeleted: true,
						singleEvents: false,
						maxResults: 100
					};

					// timeMin is only valid for a fresh listing. A sync-token pagination chain must
					// retain the same query shape and may only add pageToken on later requests.
					if (syncToken) {
						listParams.syncToken = syncToken;
					} else if (userCreatedAt) {
						listParams.timeMin = userCreatedAt.toISOString();
					}
					if (pageToken) listParams.pageToken = pageToken;

					// Execute with rate limiting protection
					response = await this.executeWithBackoff(() =>
						calendar.events.list(listParams)
					);
				} catch (listError: any) {
					// Token invalidation is normal Google API control flow. The outer catch
					// performs a full resync; report an error only if recovery fails.
					if (syncToken && !isRetry && isExpiredSyncToken(listError)) throw listError;

					console.error(`[SYNC] Error in request #${requestCount}:`, {
						code: listError.code,
						message: listError.message,
						errors: listError.errors
					});

					// Log calendar events list error
					await this.errorLogger.logAPIError(
						listError,
						'https://www.googleapis.com/calendar/v3/calendars/events/list',
						'GET',
						userId,
						{
							operation: 'syncCalendarChanges_eventsList',
							errorType: 'calendar_events_list_failure',
							calendarId,
							requestNumber: requestCount,
							syncToken: syncToken ? 'present' : 'null',
							pageToken: pageToken ? 'present' : 'null'
						}
					);

					throw listError;
				}

				if (!response || !response.data) {
					console.error('[SYNC] Invalid response from calendar API');
					throw new Error('Invalid response from Google Calendar API');
				}

				console.log(`[SYNC] Response from request #${requestCount}:`, {
					itemsCount: response.data.items?.length || 0,
					nextPageToken: response.data.nextPageToken ? 'present' : 'none',
					nextSyncToken: response.data.nextSyncToken ? 'present' : 'none',
					responseKind: response.data.kind
				});

				if (response.data.items && Array.isArray(response.data.items)) {
					allChanges = allChanges.concat(response.data.items);
					console.log(`[SYNC] Found ${response.data.items.length} events in this page`);
				}

				pageToken = response.data.nextPageToken || null;
				if (!pageToken && response.data.nextSyncToken) {
					newSyncToken = response.data.nextSyncToken;
					console.log('[SYNC] No more pages; received new sync token');
				}
			} while (pageToken);

			console.log(`[SYNC] Total changes found: ${allChanges.length}`);

			// Additional client-side filtering for events fetched with syncToken
			// (syncToken requests don't support timeMin, so we filter client-side)
			const relevantChanges =
				userCreatedAt && syncToken
					? allChanges.filter((event) => {
							const eventDate = event.updated ? new Date(event.updated) : null;
							return !eventDate || eventDate >= userCreatedAt;
						})
					: allChanges;

			if (relevantChanges.length !== allChanges.length) {
				console.log(
					`[SYNC] Filtered ${allChanges.length - relevantChanges.length} events that occurred before user creation`
				);
			}

			// Process batch of events
			const { processedCount, incomplete } = await this.processBatchEventChanges(
				userId,
				relevantChanges,
				calendarId,
				calendarSourceId,
				userData?.timezone
			);
			await this.ingestProjectChanges({
				userId,
				calendarId,
				calendarSourceId,
				events: relevantChanges,
				origin,
				// No sync token means this was a fresh listing, not a delta.
				fullListing: !syncToken,
				timezone: userData?.timezone
			});

			// Update sync token. A failed write keeps the old cursor so the same
			// changes are fetched and applied again on the next notification.
			if (incomplete) {
				console.error(
					'[SYNC] Some calendar changes failed to apply; keeping the previous sync token so they are retried'
				);
			} else if (newSyncToken && typeof newSyncToken === 'string') {
				console.log('[SYNC] Updating sync token in database');
				const { error: updateError } = await this.channelIdentityQuery(
					this.supabase.from('calendar_webhook_channels').update({
						sync_token: newSyncToken,
						updated_at: new Date().toISOString()
					}),
					userId,
					calendarId,
					calendarSourceId
				);

				if (updateError) {
					console.error('[SYNC] Failed to update sync token:', updateError);
					// Don't throw here, we've already processed events
				} else {
					console.log('[SYNC] Sync token updated successfully');
				}
			} else if (!newSyncToken) {
				console.warn(
					'[SYNC] No new sync token received - this may cause issues with next sync'
				);
			}

			console.log(
				`[SYNC] Completed: Processed ${processedCount} out of ${allChanges.length} calendar changes for user ${userId}`,
				{
					successRate:
						allChanges.length > 0
							? `${Math.round((processedCount / allChanges.length) * 100)}%`
							: 'N/A'
				}
			);

			return processedCount;
		} catch (error: any) {
			if (isGoogleOAuthReconnectError(error)) {
				console.warn('[SYNC] Calendar connection requires reconnection; sync is paused.');
				throw error;
			}

			const isTokenExpired = Boolean(syncToken) && isExpiredSyncToken(error);

			if (isTokenExpired) {
				console.log('[SYNC] *** SYNC TOKEN EXPIRED ***', {
					userId,
					calendarId,
					oldSyncTokenPresent: Boolean(syncToken),
					isRetry,
					errorCode: error.code,
					errorMessage: error.message,
					errorReason: error.errors?.[0]?.reason
				});

				// Don't retry if this is already a retry attempt
				if (isRetry) {
					console.error(
						'[SYNC] Failed to sync after token refresh - aborting to prevent loop'
					);
					throw new Error(
						'Sync token refresh failed - manual intervention may be required'
					);
				}

				console.log('[SYNC] Initiating full resync to recover from expired token');
				try {
					const resyncCount = await this.performFullResync(
						userId,
						calendarId,
						calendarSourceId
					);
					console.log(`[SYNC] Full resync processed ${resyncCount} events`);
					return resyncCount;
				} catch (resyncError) {
					console.error('[SYNC] Full resync also failed:', resyncError);

					// Log resync failure
					await this.errorLogger.logCalendarError(
						resyncError,
						'sync',
						calendarId,
						userId,
						{
							operation: 'syncCalendarChanges_resyncAfterTokenExpired',
							errorType: 'calendar_resync_after_token_expired_failure',
							calendarId,
							wasRetry: true,
							originalErrorCode: error.code
						}
					);

					throw resyncError;
				}
			}

			console.error('[SYNC] Error details:', {
				code: error.code,
				message: error.message,
				errors: error.errors,
				statusText: error.statusText,
				response: error.response?.data
			});

			// Log general sync error
			await this.errorLogger.logCalendarError(error, 'sync', calendarId, userId, {
				operation: 'syncCalendarChanges',
				errorType: 'calendar_sync_changes_failure',
				calendarId,
				syncToken: syncToken ? 'present' : 'null',
				isRetry,
				errorCode: error.code
			});

			console.error('[SYNC] Unhandled error in syncCalendarChanges:', error);
			throw error;
		}
	}

	/**
	 * Process a batch of event changes with optimized database operations
	 */
	private async processBatchEventChanges(
		userId: string,
		events: calendar_v3.Schema$Event[],
		calendarId: string,
		calendarSourceId?: string | null,
		userTimezone?: string | null
	): Promise<BatchProcessResult> {
		const result: BatchProcessResult = { processedCount: 0, incomplete: false };
		let batch: calendar_v3.Schema$Event[] = [];
		let idBytes = 0;
		const flush = async () => {
			if (!batch.length) return;
			const current = await this.processEventChangesBatch(
				userId,
				batch,
				calendarId,
				calendarSourceId,
				userTimezone
			);
			result.processedCount += current.processedCount;
			result.incomplete ||= current.incomplete;
			batch = [];
			idBytes = 0;
		};

		for (const event of events ?? []) {
			if (!event?.id) continue;
			// Include encoded separators/quotes conservatively; Google IDs are ASCII.
			const eventIdBytes = encodeURIComponent(event.id).length + 9;
			if (
				batch.length >= EVENT_BATCH_MAX_COUNT ||
				idBytes + eventIdBytes > EVENT_BATCH_MAX_ID_BYTES
			) {
				await flush();
			}
			batch.push(event);
			idBytes += eventIdBytes;
		}
		await flush();
		return result;
	}

	private async processEventChangesBatch(
		userId: string,
		events: calendar_v3.Schema$Event[],
		calendarId: string,
		calendarSourceId?: string | null,
		userTimezone?: string | null
	): Promise<BatchProcessResult> {
		const timeZone = userTimezone || 'UTC';
		let incomplete = false;
		try {
			if (!events || events.length === 0) {
				console.log('[BATCH_PROCESS] No events to process');
				return { processedCount: 0, incomplete: false };
			}

			// Extract all event IDs for batch query
			const eventIds = events.filter((e) => e && e.id).map((e) => e.id as string);

			if (eventIds.length === 0) {
				console.log('[BATCH_PROCESS] No valid event IDs found');
				return { processedCount: 0, incomplete: false };
			}

			console.log(
				`[BATCH_PROCESS] Batch querying ${eventIds.length} events for task and timeblock links`
			);

			// Batch query all task events at once
			const { data: taskEvents, error } = await this.eventIdentityQuery(
				this.supabase
					.from('task_calendar_events')
					.select('*')
					.in('calendar_event_id', eventIds)
					.eq('user_id', userId),
				calendarSourceId
			);

			if (error) {
				console.error('[BATCH_PROCESS] Error fetching task events:', error);
				return { processedCount: 0, incomplete: true };
			}

			// Also batch query time blocks
			const { data: timeBlocks, error: timeBlockError } = await this.eventIdentityQuery(
				this.supabase
					.from('time_blocks')
					.select('*')
					.in('calendar_event_id', eventIds)
					.eq('user_id', userId),
				calendarSourceId
			);

			if (timeBlockError) {
				console.error('[BATCH_PROCESS] Error fetching time blocks:', timeBlockError);
				// Don't return - continue with task events if we have them
				incomplete = true;
			}

			const taskEventRows = (taskEvents ?? []) as any[];
			const timeBlockRows = (timeBlocks ?? []) as any[];
			const taskEventsFound = taskEventRows.length;
			const timeBlocksFound = timeBlockRows.length;
			const totalFound = taskEventsFound + timeBlocksFound;

			if (totalFound === 0) {
				console.log(
					'[BATCH_PROCESS] No task-related events or timeblocks found in this batch'
				);
				return { processedCount: 0, incomplete };
			}

			console.log(
				`[BATCH_PROCESS] Found ${taskEventsFound} task-related events and ${timeBlocksFound} timeblocks`
			);

			// Create maps for quick lookup
			const taskEventMap = new Map<string, any>(
				taskEventRows.map((taskEvent) => [taskEvent.calendar_event_id, taskEvent])
			);
			const timeBlockMap = new Map<string, any>(
				timeBlockRows.map((timeBlock) => [timeBlock.calendar_event_id, timeBlock])
			);

			// Prepare batch updates
			const batchUpdates: BatchUpdates = {
				taskEventUpdates: [],
				taskEventInserts: [],
				taskUpdates: [],
				deletions: [],
				timeBlockUpdates: [],
				timeBlockDeletions: []
			};

			// Process each event and collect updates
			for (const event of events) {
				if (!event || !event.id) {
					continue;
				}

				const taskEvent = taskEventMap.get(event.id);
				const timeBlock = timeBlockMap.get(event.id);

				// Check if this is a new recurring event (has recurrence but no task)
				if (!taskEvent && !timeBlock && event.recurrence && event.recurrence.length > 0) {
					// This is a new recurring event created in Google Calendar
					// We might want to create a corresponding task
					console.log('[BATCH_PROCESS] New recurring event detected:', {
						id: event.id,
						hasRecurrence: true
					});
					// For now, we'll skip auto-creating tasks from calendar events
					// This could be a future feature if needed
					continue;
				}

				// Process timeblock changes (if this is a timeblock event)
				if (timeBlock && !taskEvent) {
					// Check sync loop prevention for timeblocks
					const SYNC_LOOP_PREVENTION_WINDOW = 5 * 60 * 1000; // 5 minutes
					if (
						timeBlock.sync_source === 'app' &&
						timeBlock.updated_at &&
						new Date(timeBlock.updated_at).getTime() >
							Date.now() - SYNC_LOOP_PREVENTION_WINDOW
					) {
						console.log('[BATCH_PROCESS] Skipping app-initiated timeblock change', {
							eventId: event.id,
							timeBlockId: timeBlock.id,
							sync_source: timeBlock.sync_source,
							updated_at: timeBlock.updated_at,
							timeSinceUpdate: Date.now() - new Date(timeBlock.updated_at).getTime()
						});
						continue;
					}

					// Handle timeblock deletion
					if (event.status === 'cancelled') {
						console.log(
							'[BATCH_PROCESS] Timeblock deleted from calendar:',
							timeBlock.id
						);
						batchUpdates.timeBlockDeletions.push(timeBlock.id);
						continue;
					}

					// Handle timeblock date/time changes
					if (event.start && event.end) {
						const startDate = parseGoogleEventTime(event.start, timeZone);
						const endDate = parseGoogleEventTime(event.end, timeZone);

						if (startDate && endDate) {
							const durationMinutes = Math.round(
								(endDate.getTime() - startDate.getTime()) / 60000
							);

							console.log('[BATCH_PROCESS] Timeblock updated from calendar:', {
								timeBlockId: timeBlock.id,
								oldStart: timeBlock.start_time,
								newStart: startDate.toISOString(),
								oldEnd: timeBlock.end_time,
								newEnd: endDate.toISOString()
							});

							batchUpdates.timeBlockUpdates.push({
								id: timeBlock.id,
								start_time: startDate.toISOString(),
								end_time: endDate.toISOString(),
								duration_minutes: durationMinutes,
								sync_source: 'google',
								sync_status: 'synced',
								last_synced_at: new Date().toISOString(),
								updated_at: new Date().toISOString()
							});
						}
					}
					continue;
				}

				if (!taskEvent) {
					// Not a task-related event or timeblock, skip
					continue;
				}

				// Check if this was a change made by our app (prevent sync loops)
				// Use a 5-minute window to account for webhook delivery delays
				const SYNC_LOOP_PREVENTION_WINDOW = 5 * 60 * 1000; // 5 minutes
				if (
					taskEvent.sync_source === 'app' &&
					taskEvent.updated_at &&
					new Date(taskEvent.updated_at).getTime() >
						Date.now() - SYNC_LOOP_PREVENTION_WINDOW
				) {
					console.log('[BATCH_PROCESS] Skipping app-initiated change', {
						eventId: event.id,
						taskEventId: taskEvent.id,
						sync_source: taskEvent.sync_source,
						updated_at: taskEvent.updated_at,
						timeSinceUpdate: Date.now() - new Date(taskEvent.updated_at).getTime()
					});
					continue;
				}

				// Handle deletion
				if (event.status === 'cancelled') {
					// Check if this is a recurring event
					if (event.recurringEventId && !taskEvent.is_master_event) {
						// This is a cancelled instance of a recurring event
						// Create or update recurring_task_instances record
						const instanceDate =
							event.originalStartTime?.dateTime || event.originalStartTime?.date;
						if (instanceDate) {
							await this.supabase.from('recurring_task_instances').upsert({
								task_id: taskEvent.task_id,
								instance_date: new Date(instanceDate).toISOString().split('T')[0],
								status: 'cancelled',
								user_id: userId,
								calendar_event_id: event.id,
								calendar_source_id: calendarSourceId ?? null,
								updated_at: new Date().toISOString()
							});
							console.log(
								'[BATCH_PROCESS] Marked recurring instance as cancelled:',
								instanceDate
							);
						}
					} else if (taskEvent.is_master_event && event.status === 'cancelled') {
						// The entire recurring series was deleted
						console.log(
							'[BATCH_PROCESS] Entire recurring series deleted:',
							taskEvent.id
						);

						// Mark all future instances as cancelled
						if (taskEvent.task_id) {
							const today = new Date().toISOString().split('T')[0];
							await this.supabase
								.from('recurring_task_instances')
								.update({
									status: 'cancelled',
									updated_at: new Date().toISOString()
								})
								.eq('task_id', taskEvent.task_id)
								.eq('user_id', userId)
								.gte('instance_date', today);

							// Update the task to mark it as cancelled/inactive
							batchUpdates.taskUpdates.push({
								id: taskEvent.task_id,
								status: 'cancelled',
								updated_at: new Date().toISOString()
							});
						}

						// Delete the master calendar event record
						batchUpdates.deletions.push({
							id: taskEvent.id,
							calendar_event_id: event.id
						});
					} else {
						// Regular deletion
						batchUpdates.deletions.push({
							id: taskEvent.id,
							calendar_event_id: event.id
						});
						if (taskEvent.task_id) {
							batchUpdates.taskUpdates.push({
								id: taskEvent.task_id,
								updated_at: new Date().toISOString()
							});
						}
					}
				}
				// Handle RRULE changes for master recurring events
				else if (event.recurrence && taskEvent.is_master_event) {
					// The recurrence rule has been updated
					console.log(
						'[BATCH_PROCESS] Recurrence rule updated for master event:',
						event.id
					);

					// Parse the new RRULE to determine the pattern and end date
					const rrule = event.recurrence[0] || '';
					const pattern = this.parseRecurrencePattern(rrule);
					const endDate = this.parseRecurrenceEndDate(rrule);

					// Update the task with new recurrence pattern and end date
					if (taskEvent.task_id && pattern) {
						const taskUpdate: any = {
							id: taskEvent.task_id,
							recurrence_pattern: pattern,
							updated_at: new Date().toISOString()
						};

						// Update end date if it changed
						if (endDate !== undefined) {
							taskUpdate.recurrence_ends = endDate;
						}

						batchUpdates.taskUpdates.push(taskUpdate);

						// Update the calendar event record
						batchUpdates.taskEventUpdates.push({
							id: taskEvent.id,
							recurrence_rule: rrule,
							last_synced_at: new Date().toISOString(),
							sync_status: 'synced',
							sync_source: 'google'
						});
					}
				}
				// Handle date/time changes
				else if (event.start && event.end) {
					const startDate = parseGoogleEventTime(event.start, timeZone);
					const endDate = parseGoogleEventTime(event.end, timeZone);

					if (startDate && endDate) {
						const newStart = startDate.toISOString();
						const durationMinutes = Math.round(
							(endDate.getTime() - startDate.getTime()) / 60000
						);

						// Check if this is a recurring event instance that was modified
						if (event.recurringEventId && taskEvent.is_master_event) {
							// This is a modified instance of a recurring event
							const instanceDate =
								event.originalStartTime?.dateTime ||
								event.originalStartTime?.date ||
								newStart;

							// Check if the event was marked as completed (common pattern: title starts with ✓ or DONE)
							const isCompleted =
								event.summary?.startsWith('✓') ||
								event.summary?.toLowerCase().startsWith('done:') ||
								(event.status === 'confirmed' &&
									event.transparency === 'transparent');

							// Create or update recurring_task_instances record for the exception
							await this.supabase.from('recurring_task_instances').upsert({
								task_id: taskEvent.task_id,
								instance_date: new Date(instanceDate).toISOString().split('T')[0],
								status: isCompleted ? 'completed' : 'scheduled',
								completed_at: isCompleted ? new Date().toISOString() : null,
								user_id: userId,
								calendar_event_id: event.id,
								calendar_source_id: calendarSourceId ?? null,
								notes: JSON.stringify({
									modified: true,
									newStart: startDate.toISOString(),
									newEnd: endDate.toISOString(),
									title: event.summary,
									completed: isCompleted
								})
							});

							// Create an exception event record
							batchUpdates.taskEventInserts.push({
								id: crypto.randomUUID(),
								task_id: taskEvent.task_id,
								user_id: userId,
								calendar_event_id: event.id,
								calendar_id: calendarId,
								calendar_source_id: calendarSourceId ?? null,
								event_start: startDate.toISOString(),
								event_end: endDate.toISOString(),
								event_title: event.summary || taskEvent.event_title,
								is_exception: true,
								exception_type: 'modified',
								recurrence_instance_date: new Date(instanceDate)
									.toISOString()
									.split('T')[0],
								recurrence_master_id: taskEvent.id,
								last_synced_at: new Date().toISOString(),
								sync_status: 'synced',
								sync_source: 'google'
							});

							console.log(
								'[BATCH_PROCESS] Created exception for recurring instance:',
								instanceDate
							);
						} else {
							// Regular event update
							// Add task_calendar_event update
							batchUpdates.taskEventUpdates.push({
								id: taskEvent.id,
								calendar_event_id: event.id,
								event_start: startDate.toISOString(),
								event_end: endDate.toISOString(),
								event_title: event.summary || taskEvent.event_title,
								last_synced_at: new Date().toISOString(),
								sync_status: 'synced',
								sync_source: 'google',
								sync_version: (taskEvent.sync_version || 0) + 1
							});

							// Add task update if linked
							if (taskEvent.task_id) {
								batchUpdates.taskUpdates.push({
									id: taskEvent.task_id,
									title: event.summary || taskEvent.event_title,
									start_date: startDate.toISOString(),
									duration_minutes: durationMinutes,
									updated_at: new Date().toISOString()
								});
							}
						}
					}
				}
			}

			// Execute batch updates
			let processedCount = 0;

			// Batch delete task_calendar_events
			if (batchUpdates.deletions.length > 0) {
				console.log(
					`[BATCH_PROCESS] Deleting ${batchUpdates.deletions.length} cancelled events`
				);
				const { error: deleteError } = await this.supabase
					.from('task_calendar_events')
					.delete()
					.in(
						'id',
						batchUpdates.deletions.map((deletion) => deletion.id)
					);

				if (deleteError) {
					incomplete = true;
					console.error('[BATCH_PROCESS] Error deleting events:', deleteError);
				} else {
					processedCount += batchUpdates.deletions.length;
				}
			}

			// Update task_calendar_events row by row. An upsert of partial rows fails
			// Postgres NOT NULL checks before conflict resolution runs.
			if (batchUpdates.taskEventUpdates.length > 0) {
				console.log(
					`[BATCH_PROCESS] Updating ${batchUpdates.taskEventUpdates.length} task events`
				);
				const updateErrors = await this.applyRowPatches(
					'task_calendar_events',
					batchUpdates.taskEventUpdates
				);
				if (updateErrors.length > 0) {
					incomplete = true;
					console.error('[BATCH_PROCESS] Error updating task events:', updateErrors);
				}
				processedCount += batchUpdates.taskEventUpdates.length - updateErrors.length;
			}

			if (batchUpdates.taskEventInserts.length > 0) {
				const { error: insertError } = await this.supabase
					.from('task_calendar_events')
					.insert(batchUpdates.taskEventInserts);

				if (insertError) {
					incomplete = true;
					console.error('[BATCH_PROCESS] Error inserting exception events:', insertError);
				} else {
					processedCount += batchUpdates.taskEventInserts.length;
				}
			}

			// Batch update tasks (de-duplicate by ID)
			if (batchUpdates.taskUpdates.length > 0) {
				// De-duplicate task updates by ID (keep latest)
				const uniqueTaskUpdates = Array.from(
					new Map(batchUpdates.taskUpdates.map((update) => [update.id, update])).values()
				);

				console.log(`[BATCH_PROCESS] Updating ${uniqueTaskUpdates.length} tasks`);
				let taskUpdateError: Error | null = null;
				const projectAccessCache = new Map<string, boolean>();
				for (const taskUpdate of uniqueTaskUpdates) {
					try {
						const existingTask = await this.loadWritableOntoTask(
							userId,
							taskUpdate.id,
							projectAccessCache
						);
						if (!existingTask) {
							console.warn(
								'[BATCH_PROCESS] Skipping task the calendar owner cannot edit',
								{ taskId: taskUpdate.id }
							);
							continue;
						}

						const existingProps = existingTask.props;
						const nextProps =
							typeof taskUpdate.duration_minutes === 'number'
								? {
										...existingProps,
										duration_minutes: taskUpdate.duration_minutes
									}
								: existingProps;

						const updatePayload: Record<string, unknown> = {
							updated_at: taskUpdate.updated_at
						};
						if (typeof taskUpdate.title === 'string') {
							updatePayload.title = taskUpdate.title;
						}
						if (typeof taskUpdate.start_date === 'string') {
							updatePayload.start_at = taskUpdate.start_date;
						}
						if (typeof taskUpdate.duration_minutes === 'number') {
							updatePayload.props = nextProps;
						}

						const { error: updateError } = await this.supabase
							.from('onto_tasks')
							.update(updatePayload)
							.eq('id', taskUpdate.id);

						if (updateError) {
							throw updateError;
						}
					} catch (error) {
						taskUpdateError =
							error instanceof Error
								? error
								: new Error('Failed to update onto task');
						console.error('[BATCH_PROCESS] Error updating ontology task:', error);
					}
				}

				if (taskUpdateError) {
					incomplete = true;
					console.error('[BATCH_PROCESS] Error updating tasks:', taskUpdateError);
				}
			}

			// Batch update timeblocks
			if (batchUpdates.timeBlockUpdates.length > 0) {
				console.log(
					`[BATCH_PROCESS] Updating ${batchUpdates.timeBlockUpdates.length} timeblocks`
				);
				const timeBlockUpdateErrors = await this.applyRowPatches(
					'time_blocks',
					batchUpdates.timeBlockUpdates
				);
				if (timeBlockUpdateErrors.length > 0) {
					incomplete = true;
					console.error(
						'[BATCH_PROCESS] Error updating timeblocks:',
						timeBlockUpdateErrors
					);
				}
				processedCount +=
					batchUpdates.timeBlockUpdates.length - timeBlockUpdateErrors.length;
			}

			// Batch delete timeblocks (soft delete)
			if (batchUpdates.timeBlockDeletions.length > 0) {
				console.log(
					`[BATCH_PROCESS] Soft-deleting ${batchUpdates.timeBlockDeletions.length} timeblocks`
				);
				const { error: timeBlockDeleteError } = await this.supabase
					.from('time_blocks')
					.update({
						sync_status: 'deleted',
						sync_source: 'google',
						updated_at: new Date().toISOString(),
						last_synced_at: new Date().toISOString()
					})
					.in('id', batchUpdates.timeBlockDeletions);

				if (timeBlockDeleteError) {
					incomplete = true;
					console.error(
						'[BATCH_PROCESS] Error deleting timeblocks:',
						timeBlockDeleteError
					);
				} else {
					processedCount += batchUpdates.timeBlockDeletions.length;
				}
			}

			console.log(
				`[BATCH_PROCESS] Completed: processed ${processedCount} out of ${totalFound} events (${taskEventsFound} tasks, ${timeBlocksFound} timeblocks)`
			);

			// Phase 3: Update scheduled SMS messages for affected events
			try {
				console.log('[BATCH_PROCESS] Checking for scheduled SMS updates...');

				// Extract event changes for SMS processing
				const eventChanges = ScheduledSmsUpdateService.extractEventChangesFromBatch(
					[...batchUpdates.taskEventUpdates, ...batchUpdates.taskEventInserts],
					batchUpdates.deletions
				);

				if (eventChanges.length > 0) {
					const smsResult = await this.smsUpdateService.processCalendarEventChanges(
						userId,
						eventChanges
					);

					console.log('[BATCH_PROCESS] SMS update results:', {
						cancelled: smsResult.cancelled,
						rescheduled: smsResult.updated,
						regenerated: smsResult.regenerated,
						errors: smsResult.errors
					});
				} else {
					console.log('[BATCH_PROCESS] No SMS updates needed');
				}
			} catch (smsError) {
				// Don't fail the entire batch if SMS updates fail
				console.error('[BATCH_PROCESS] Error updating scheduled SMS:', smsError);

				// Log SMS update error
				await this.errorLogger.logAPIError(
					smsError,
					'/api/sms/update-scheduled',
					'POST',
					userId,
					{
						operation: 'processBatchEventChanges_smsUpdate',
						errorType: 'sms_scheduled_update_failure',
						eventChangesCount:
							batchUpdates.taskEventUpdates.length + batchUpdates.deletions.length
					}
				);
			}

			return { processedCount, incomplete };
		} catch (error) {
			console.error('[BATCH_PROCESS] Error in batch processing:', error);

			// Log batch processing error
			await this.errorLogger.logDatabaseError(
				error,
				'UPSERT',
				'task_calendar_events',
				userId,
				{
					operation: 'processBatchEventChanges',
					errorType: 'calendar_batch_processing_failure',
					calendarId,
					eventsCount: events.length
				}
			);

			return { processedCount: 0, incomplete: true };
		}
	}

	/**
	 * Apply `{ id, ...patch }` records as individual updates. Returns the errors
	 * for rows that failed; an empty array means every row was written.
	 */
	private async applyRowPatches(
		table: 'task_calendar_events' | 'time_blocks',
		patches: Array<{ id: string } & Record<string, unknown>>
	): Promise<unknown[]> {
		const results = await Promise.all(
			patches.map(async ({ id, ...patch }) => {
				const { error } = await this.supabase.from(table).update(patch).eq('id', id);
				return error ?? null;
			})
		);
		return results.filter((error) => error !== null);
	}

	/**
	 * Process a single event change (kept for backward compatibility)
	 */
	private async processEventChange(
		userId: string,
		event: calendar_v3.Schema$Event,
		calendarId: string,
		calendarSourceId?: string | null
	): Promise<boolean> {
		try {
			if (!event || !event.id) {
				console.log('[PROCESS] Invalid event or missing event ID');
				return false;
			}

			// Check if this event is linked to a task
			const { data: taskEvent, error } = await this.eventIdentityQuery(
				this.supabase
					.from('task_calendar_events')
					.select('*')
					.eq('calendar_event_id', event.id)
					.eq('user_id', userId),
				calendarSourceId
			).single();

			if (error || !taskEvent) {
				// Not a task-related event, ignore
				return false;
			}

			// Check if this was a change made by our app (prevent sync loops)
			// Use same window as batch processing for consistency
			const SYNC_LOOP_PREVENTION_WINDOW = 5 * 60 * 1000; // 5 minutes
			if (
				taskEvent.sync_source === 'app' &&
				taskEvent.updated_at &&
				new Date(taskEvent.updated_at).getTime() > Date.now() - SYNC_LOOP_PREVENTION_WINDOW
			) {
				console.log('[PROCESS] Skipping app-initiated change', {
					eventId: event.id,
					sync_source: taskEvent.sync_source,
					timeSinceUpdate: Date.now() - new Date(taskEvent.updated_at).getTime()
				});
				return false;
			}

			// Handle deletion
			if (event.status === 'cancelled') {
				return await this.handleEventDeletion(userId, taskEvent);
			}

			// Handle date/time changes
			if (event.start && event.end) {
				return await this.handleEventUpdate(userId, taskEvent, event);
			}

			return false;
		} catch (error) {
			console.error('Error processing event change:', error);

			// Log event processing error
			await this.errorLogger.logDatabaseError(
				error,
				'SELECT',
				'task_calendar_events',
				userId,
				{
					operation: 'processEventChange',
					errorType: 'calendar_event_processing_failure',
					calendarId,
					eventId: event.id
				}
			);

			return false;
		}
	}

	/**
	 * Parse RRULE to extract recurrence pattern
	 */
	private parseRecurrencePattern(rrule: string): string | null {
		if (!rrule) return null;

		// Remove RRULE: prefix if present
		const rule = rrule.replace('RRULE:', '');

		// Parse frequency
		if (rule.includes('FREQ=DAILY')) {
			if (rule.includes('BYDAY=MO,TU,WE,TH,FR')) {
				return 'weekdays';
			}
			return 'daily';
		}

		if (rule.includes('FREQ=WEEKLY')) {
			if (rule.includes('INTERVAL=2')) {
				return 'biweekly';
			}
			if (rule.includes('BYDAY=MO,TU,WE,TH,FR')) {
				return 'weekdays';
			}
			return 'weekly';
		}

		if (rule.includes('FREQ=MONTHLY')) {
			if (rule.includes('INTERVAL=3')) {
				return 'quarterly';
			}
			return 'monthly';
		}

		if (rule.includes('FREQ=YEARLY')) {
			return 'yearly';
		}

		// Default to weekly if we can't determine
		return 'weekly';
	}

	/**
	 * Parse RRULE to extract end date
	 */
	private parseRecurrenceEndDate(rrule: string): string | null | undefined {
		if (!rrule) return undefined;

		// Remove RRULE: prefix if present
		const rule = rrule.replace('RRULE:', '');

		// Check for UNTIL parameter
		const untilMatch = rule.match(/UNTIL=(\d{8}T?\d{6}?Z?)/);
		if (untilMatch && untilMatch[1]) {
			const untilStr = untilMatch[1];
			// Parse YYYYMMDD or YYYYMMDDTHHMMSSZ format
			const year = untilStr.substring(0, 4);
			const month = untilStr.substring(4, 6);
			const day = untilStr.substring(6, 8);

			const date = new Date(`${year}-${month}-${day}`);
			if (!isNaN(date.getTime())) {
				return date.toISOString();
			}
		}

		// Check for COUNT parameter (we can't determine exact end date without calculating)
		if (rule.includes('COUNT=')) {
			// Return undefined to indicate we can't determine the end date
			return undefined;
		}

		// No end date specified (infinite recurrence)
		return null;
	}

	/**
	 * Handle event deletion
	 */
	private async handleEventDeletion(userId: string, taskEvent: any): Promise<boolean> {
		try {
			// Delete the task_calendar_event record
			await this.supabase.from('task_calendar_events').delete().eq('id', taskEvent.id);

			// Optionally update task status or add a note
			if (taskEvent.task_id && (await this.loadWritableOntoTask(userId, taskEvent.task_id))) {
				await this.supabase
					.from('onto_tasks')
					.update({
						updated_at: new Date().toISOString()
						// You might want to add a note or change status
					})
					.eq('id', taskEvent.task_id);
			}

			console.log(`Deleted task_calendar_event ${taskEvent.id} due to calendar deletion`);
			return true;
		} catch (error) {
			console.error('Error handling event deletion:', error);

			// Log event deletion error
			await this.errorLogger.logCalendarError(
				error,
				'delete',
				taskEvent.calendar_id,
				userId,
				{
					operation: 'handleEventDeletion',
					errorType: 'calendar_event_deletion_failure',
					taskEventId: taskEvent.id,
					taskId: taskEvent.task_id
				}
			);

			return false;
		}
	}

	/**
	 * Handle event update (date/time changes)
	 */
	private async handleEventUpdate(
		userId: string,
		taskEvent: any,
		googleEvent: calendar_v3.Schema$Event
	): Promise<boolean> {
		try {
			// Parse the new start and end times
			const newStart = googleEvent.start?.dateTime || googleEvent.start?.date;
			const newEnd = googleEvent.end?.dateTime || googleEvent.end?.date;

			if (!newStart || !newEnd) return false;

			const startDate = new Date(newStart);
			const endDate = new Date(newEnd);

			// Calculate new duration in minutes
			const durationMinutes = Math.round((endDate.getTime() - startDate.getTime()) / 60000);

			// Update task_calendar_event
			await this.supabase
				.from('task_calendar_events')
				.update({
					event_start: startDate.toISOString(),
					event_end: endDate.toISOString(),
					event_title: googleEvent.summary || taskEvent.event_title,
					last_synced_at: new Date().toISOString(),
					sync_status: 'synced',
					sync_source: 'google',
					sync_version: (taskEvent.sync_version || 0) + 1
				})
				.eq('id', taskEvent.id);

			// Update the task's start_date and duration
			const existingTask = taskEvent.task_id
				? await this.loadWritableOntoTask(userId, taskEvent.task_id)
				: null;
			if (existingTask) {
				const nextProps = {
					...existingTask.props,
					duration_minutes: durationMinutes
				};

				await this.supabase
					.from('onto_tasks')
					.update({
						start_at: startDate.toISOString(),
						props: nextProps,
						updated_at: new Date().toISOString()
					})
					.eq('id', taskEvent.task_id);
			}

			console.log(`Updated task ${taskEvent.task_id} from Google Calendar change`);
			return true;
		} catch (error) {
			console.error('Error handling event update:', error);

			// Log event update error
			await this.errorLogger.logCalendarError(
				error,
				'update',
				taskEvent.calendar_id,
				userId,
				{
					operation: 'handleEventUpdate',
					errorType: 'calendar_event_update_failure',
					taskEventId: taskEvent.id,
					taskId: taskEvent.task_id,
					googleEventId: googleEvent.id
				}
			);

			return false;
		}
	}

	/**
	 * Unregister webhook
	 */
	/**
	 * Tasker 154: every project calendar is watched, so edits made in Google flow back.
	 * The first time a project calendar is seen (inbound_backfilled_at is null) its source gets
	 * read + sync turned on, it is watched, and its upcoming events are copied into the
	 * project. After that the user's calendar settings win: a source they turn off stays off.
	 */
	async ensureProjectCalendarsWatched(
		webhookUrl: string,
		options: { userId?: string; limit?: number } = {}
	): Promise<{ checked: number; enabled: number; registered: number; failed: number }> {
		const summary = { checked: 0, enabled: 0, registered: 0, failed: 0 };
		let query = this.supabase
			.from('project_calendars')
			.select('id, user_id, calendar_id, calendar_source_id, inbound_backfilled_at')
			.eq('sync_enabled', true)
			.order('created_at', { ascending: true })
			.limit(Math.max(1, Math.min(options.limit ?? 200, 500)));
		if (options.userId) query = query.eq('user_id', options.userId);
		const { data: projectCalendars, error } = await query;
		if (error) throw error;
		const rows = (projectCalendars ?? []) as Array<{
			id: string;
			user_id: string;
			calendar_id: string;
			calendar_source_id: string | null;
			inbound_backfilled_at: string | null;
		}>;
		if (!rows.length) return summary;

		const userIds = [...new Set(rows.map((row) => row.user_id))];
		const [{ data: sources, error: sourceError }, { data: channels, error: channelError }] =
			await Promise.all([
				this.supabase
					.from('user_calendar_sources')
					.select('id, user_id, provider_calendar_id, sync_enabled, access_role')
					.in('user_id', userIds)
					.is('deleted_at', null)
					.is('provider_deleted_at', null),
				this.supabase
					.from('calendar_webhook_channels')
					.select('user_id, calendar_id, calendar_source_id')
					.in('user_id', userIds)
			]);
		if (sourceError) throw sourceError;
		if (channelError) throw channelError;
		const sourceRows = (sources ?? []) as Array<{
			id: string;
			user_id: string;
			provider_calendar_id: string;
			sync_enabled: boolean;
			access_role: string;
		}>;
		const watchedSources = new Set(
			(channels ?? []).map((channel: any) => channel.calendar_source_id).filter(Boolean)
		);
		const watchedLegacy = new Set(
			(channels ?? [])
				.filter((channel: any) => !channel.calendar_source_id)
				.map((channel: any) => `${channel.user_id}:${channel.calendar_id}`)
		);
		const usersWithSources = new Set(sourceRows.map((source) => source.user_id));
		const seen = new Set<string>();

		for (const row of rows) {
			const source =
				sourceRows.find((candidate) => candidate.id === row.calendar_source_id) ??
				sourceRows.find(
					(candidate) =>
						candidate.user_id === row.user_id &&
						candidate.provider_calendar_id === row.calendar_id
				);
			const key = source ? `source:${source.id}` : `legacy:${row.user_id}:${row.calendar_id}`;
			const firstTime = !row.inbound_backfilled_at;
			if (seen.has(key)) {
				if (firstTime) await this.markProjectCalendarBackfilled(row.id);
				continue;
			}
			seen.add(key);
			summary.checked += 1;

			try {
				if (source) {
					if (!source.sync_enabled) {
						if (
							!firstTime ||
							!['owner', 'writer', 'writerWithoutPrivateAccess'].includes(
								source.access_role
							)
						) {
							continue;
						}
						const { error: prefError } = await this.supabase.rpc(
							'set_calendar_source_preferences',
							{
								p_user_id: source.user_id,
								p_calendar_source_id: source.id,
								p_read_enabled: true,
								p_sync_enabled: true
							}
						);
						if (prefError) throw prefError;
						summary.enabled += 1;
					}
					if (!watchedSources.has(source.id)) {
						const result = await this.registerWebhook(
							source.user_id,
							webhookUrl,
							source.provider_calendar_id,
							source.id
						);
						if (!result.success) throw new Error(result.error ?? 'watch failed');
						summary.registered += 1;
					}
					if (
						firstTime &&
						(await this.backfillProjectCalendar(
							source.user_id,
							source.provider_calendar_id,
							source.id
						))
					) {
						await this.markProjectCalendarBackfilled(row.id);
					}
				} else {
					// Multi-account users always have sources; a missing one is a stale link.
					if (usersWithSources.has(row.user_id)) continue;
					if (!watchedLegacy.has(`${row.user_id}:${row.calendar_id}`)) {
						const result = await this.registerWebhook(
							row.user_id,
							webhookUrl,
							row.calendar_id,
							null
						);
						if (!result.success) throw new Error(result.error ?? 'watch failed');
						summary.registered += 1;
					}
					if (
						firstTime &&
						(await this.backfillProjectCalendar(row.user_id, row.calendar_id, null))
					) {
						await this.markProjectCalendarBackfilled(row.id);
					}
				}
			} catch (error) {
				summary.failed += 1;
				console.error('[PROJECT_CALENDAR_WATCH] Failed to watch a project calendar:', {
					projectCalendarId: row.id,
					userId: row.user_id,
					error: error instanceof Error ? error.message : String(error)
				});
			}
		}
		return summary;
	}

	private async markProjectCalendarBackfilled(projectCalendarId: string): Promise<void> {
		const { error } = await this.supabase
			.from('project_calendars')
			.update({ inbound_backfilled_at: new Date().toISOString() })
			.eq('id', projectCalendarId);
		if (error) console.error('[PROJECT_CALENDAR_WATCH] Failed to mark backfill:', error);
	}

	/** Copy a newly watched project calendar's upcoming events into its project. */
	async backfillProjectCalendar(
		userId: string,
		calendarId: string,
		calendarSourceId: string | null
	): Promise<boolean> {
		try {
			const runtime = await this.resolveCalendarRuntime(userId, calendarId, calendarSourceId);
			const now = new Date();
			const timeMax = new Date(now.getTime() + PROJECT_CALENDAR_BACKFILL_DAYS * 86_400_000);
			const events: calendar_v3.Schema$Event[] = [];
			let pageToken: string | undefined;
			let pages = 0;
			do {
				pages += 1;
				const response = await this.executeWithBackoff(() =>
					runtime.calendar.events.list({
						calendarId: runtime.providerCalendarId,
						timeMin: now.toISOString(),
						timeMax: timeMax.toISOString(),
						singleEvents: false,
						showDeleted: false,
						maxResults: 250,
						pageToken
					})
				);
				events.push(...(response.data.items ?? []));
				pageToken = response.data.nextPageToken ?? undefined;
			} while (pageToken && pages < 10);

			const { data: userData } = await this.supabase
				.from('users')
				.select('timezone')
				.eq('id', userId)
				.maybeSingle();
			await this.ingestProjectChanges({
				userId,
				calendarId: runtime.providerCalendarId,
				calendarSourceId: runtime.calendarSourceId,
				events,
				origin: 'backfill',
				fullListing: false,
				timezone: (userData as { timezone?: string | null } | null)?.timezone
			});
			return true;
		} catch (error) {
			console.error('[PROJECT_CALENDAR_WATCH] Backfill failed:', {
				userId,
				calendarId,
				error: error instanceof Error ? error.message : String(error)
			});
			return false;
		}
	}

	/**
	 * Google says some push notifications are dropped. Channels that have been quiet for a
	 * while get the same incremental sync a notification would trigger.
	 */
	async sweepQuietChannels(
		options: { quietHours?: number; limit?: number } = {}
	): Promise<{ swept: number; failed: number }> {
		const quietSince = new Date(
			Date.now() - (options.quietHours ?? SWEEP_QUIET_HOURS) * 3_600_000
		).toISOString();
		const { data, error } = await this.supabase
			.from('calendar_webhook_channels')
			.select('user_id, calendar_id, calendar_source_id, sync_token, expiration')
			.lt('updated_at', quietSince)
			.gt('expiration', Date.now())
			.not('sync_token', 'is', null)
			.order('updated_at', { ascending: true })
			.limit(Math.max(1, Math.min(options.limit ?? 25, 100)));
		if (error) throw error;
		let swept = 0;
		let failed = 0;
		for (const channel of (data ?? []) as Array<{
			user_id: string;
			calendar_id: string;
			calendar_source_id: string | null;
			sync_token: string | null;
		}>) {
			try {
				await this.syncCalendarChanges(
					channel.user_id,
					channel.calendar_id,
					channel.sync_token,
					false,
					channel.calendar_source_id,
					'sweep'
				);
				swept += 1;
			} catch (sweepError) {
				failed += 1;
				console.error('[SWEEP] Calendar catch-up sync failed:', {
					userId: channel.user_id,
					calendarId: channel.calendar_id,
					error: sweepError instanceof Error ? sweepError.message : String(sweepError)
				});
			}
		}
		return { swept, failed };
	}

	async unregisterWebhook(
		userId: string,
		calendarId: string = 'primary',
		calendarSourceId?: string | null
	): Promise<void> {
		try {
			// Get channel info
			const { data: channel } = await this.channelIdentityQuery(
				this.supabase.from('calendar_webhook_channels').select('*'),
				userId,
				calendarId,
				calendarSourceId
			).maybeSingle();

			if (channel) {
				try {
					const runtime = await this.resolveCalendarRuntime(
						userId,
						channel.calendar_id,
						channel.calendar_source_id
					);
					await runtime.calendar.channels.stop({
						requestBody: {
							id: channel.channel_id,
							resourceId: channel.resource_id
						}
					});
				} catch (error) {
					console.error('Error stopping Google channel:', error);

					// Provider cleanup is best effort. Delete the local channel below so a stale or
					// no-longer-capable source cannot be renewed forever.
					await this.errorLogger.logAPIError(
						error,
						'https://www.googleapis.com/calendar/v3/channels/stop',
						'POST',
						userId,
						{
							operation: 'unregisterWebhook_stopChannel',
							errorType: 'calendar_channel_stop_failure',
							channelId: channel.channel_id,
							calendarId: channel.calendar_id,
							calendarSourceId: channel.calendar_source_id
						}
					);
				}

				// Delete from database
				const { error: deleteError } = await this.supabase
					.from('calendar_webhook_channels')
					.delete()
					.eq('id', channel.id);
				if (deleteError) throw deleteError;
			}
		} catch (error) {
			console.error('Error unregistering webhook:', error);

			// Log webhook unregister error
			await this.errorLogger.logDatabaseError(
				error,
				'DELETE',
				'calendar_webhook_channels',
				userId,
				{
					operation: 'unregisterWebhook',
					errorType: 'calendar_webhook_unregister_failure',
					calendarId,
					calendarSourceId: calendarSourceId ?? null
				}
			);
		}
	}

	async unregisterConnectionWebhooks(userId: string, connectionId: string): Promise<number> {
		const { data: sources, error } = await this.supabase
			.from('user_calendar_sources')
			.select('id, provider_calendar_id')
			.eq('user_id', userId)
			.eq('connection_id', connectionId)
			.is('deleted_at', null);
		if (error) throw error;

		let attempted = 0;
		for (const source of sources ?? []) {
			await this.unregisterWebhook(userId, source.provider_calendar_id, source.id);
			attempted += 1;
		}
		return attempted;
	}

	async unregisterUserWebhooks(userId: string): Promise<number> {
		const { data: channels, error } = await this.supabase
			.from('calendar_webhook_channels')
			.select('calendar_id, calendar_source_id')
			.eq('user_id', userId);
		if (error) throw error;

		let attempted = 0;
		for (const channel of channels ?? []) {
			await this.unregisterWebhook(
				userId,
				channel.calendar_id ?? 'primary',
				channel.calendar_source_id
			);
			attempted += 1;
		}
		return attempted;
	}

	async reconcileSourceWebhooks(
		webhookUrl: string,
		limit = 100
	): Promise<{
		attempted: number;
		registered: number;
		failed: number;
		hasMore: boolean;
	}> {
		const boundedLimit = Math.max(1, Math.min(limit, 100));
		const scanPageSize = 500;
		let offset = 0;
		let scannedAllSources = false;
		const missing: Array<{ id: string; user_id: string; provider_calendar_id: string }> = [];

		// Scan until we have one page of repair work (plus one has-more sentinel). This avoids
		// repeatedly inspecting the same healthy first page and starving later users.
		while (!scannedAllSources && missing.length <= boundedLimit) {
			const { data: sources, error } = await this.supabase
				.from('user_calendar_sources')
				.select('id, user_id, provider_calendar_id')
				.eq('sync_enabled', true)
				.is('provider_deleted_at', null)
				.is('deleted_at', null)
				.order('created_at', { ascending: true })
				.range(offset, offset + scanPageSize - 1);
			if (error) throw error;

			const sourcePage = (sources ?? []) as Array<{
				id: string;
				user_id: string;
				provider_calendar_id: string;
			}>;
			if (sourcePage.length === 0) break;
			const sourceIds = sourcePage.map((source) => source.id);
			const { data: channels, error: channelError } = await this.supabase
				.from('calendar_webhook_channels')
				.select('calendar_source_id')
				.in('calendar_source_id', sourceIds);
			if (channelError) throw channelError;

			const registeredSourceIds = new Set(
				(channels ?? [])
					.map((channel) => channel.calendar_source_id)
					.filter((sourceId): sourceId is string => typeof sourceId === 'string')
			);
			for (const source of sourcePage) {
				if (!registeredSourceIds.has(source.id)) missing.push(source);
				if (missing.length > boundedLimit) break;
			}

			offset += sourcePage.length;
			scannedAllSources = sourcePage.length < scanPageSize;
		}

		const repairPage = missing.slice(0, boundedLimit);
		let registered = 0;
		let failed = 0;
		for (const source of repairPage) {
			const result = await this.registerWebhook(
				source.user_id,
				webhookUrl,
				source.provider_calendar_id,
				source.id
			);
			if (result.success) registered += 1;
			else failed += 1;
		}

		return {
			attempted: repairPage.length,
			registered,
			failed,
			hasMore: missing.length > boundedLimit || !scannedAllSources
		};
	}

	/**
	 * Renew expiring webhooks
	 */
	async renewExpiringWebhooks(
		webhookUrl: string,
		options: { rotateAll?: boolean } = {}
	): Promise<{
		attempted: number;
		renewed: number;
		failed: number;
		rotateAll: boolean;
		hasMore: boolean;
	}> {
		const summary = {
			attempted: 0,
			renewed: 0,
			failed: 0,
			rotateAll: options.rotateAll === true,
			hasMore: false
		};
		try {
			// Find webhooks expiring in next 24 hours
			const expirationThreshold = Date.now() + 24 * 60 * 60 * 1000;

			let channelsQuery = this.supabase
				.from('calendar_webhook_channels')
				.select('*')
				.order('updated_at', { ascending: true })
				.limit(101);
			if (!summary.rotateAll) {
				channelsQuery = channelsQuery.lt('expiration', expirationThreshold);
			}
			const { data: expiringChannels, error: channelsError } = await channelsQuery;
			if (channelsError) throw channelsError;

			if (expiringChannels && expiringChannels.length > 0) {
				summary.hasMore = expiringChannels.length > 100;
				for (const channel of expiringChannels.slice(0, 100)) {
					summary.attempted += 1;
					console.log(
						`${summary.rotateAll ? 'Rotating' : 'Renewing'} webhook for user ${channel.user_id}`
					);

					try {
						// Perform a final sync before renewal to catch any pending changes
						await this.syncCalendarChanges(
							channel.user_id,
							channel.calendar_id,
							channel.sync_token,
							false,
							channel.calendar_source_id
						);
					} catch (syncError) {
						console.error(
							`Failed to sync before renewal for user ${channel.user_id}:`,
							syncError
						);

						if (isGoogleOAuthReconnectError(syncError)) {
							// GoogleOAuthService has quarantined the unusable legacy grant and removed
							// its compatibility channel. Do not re-register it or duplicate the one
							// actionable invalid-grant incident on every cron cycle. If the row
							// survives (e.g. a source connection), move it to the back of the
							// updated_at queue so it cannot pin the head of every renewal batch.
							summary.failed += 1;
							await this.supabase
								.from('calendar_webhook_channels')
								.update({ updated_at: new Date().toISOString() })
								.eq('id', channel.id);
							continue;
						}

						// Log sync error before renewal
						await this.errorLogger.logCalendarError(
							syncError,
							'sync',
							channel.calendar_id,
							channel.user_id,
							{
								operation: 'renewExpiringWebhooks_preRenewalSync',
								errorType: 'calendar_pre_renewal_sync_failure',
								calendarId: channel.calendar_id,
								channelId: channel.channel_id
							}
						);
					}

					// Registration rotates atomically: it persists the replacement before stopping
					// the prior provider channel and preserves the incremental sync cursor.
					const registration = await this.registerWebhook(
						channel.user_id,
						webhookUrl,
						channel.calendar_id,
						channel.calendar_source_id
					);
					if (registration.success) {
						summary.renewed += 1;
					} else {
						summary.failed += 1;
						// Move a persistently failing row to the back of the fair renewal queue.
						await this.supabase
							.from('calendar_webhook_channels')
							.update({ updated_at: new Date().toISOString() })
							.eq('id', channel.id);
					}
				}
			}
		} catch (error) {
			summary.failed += Math.max(1, summary.attempted - summary.renewed - summary.failed);
			console.error('Error renewing webhooks:', error);

			// Log webhook renewal error
			await this.errorLogger.logDatabaseError(
				error,
				'SELECT',
				'calendar_webhook_channels',
				undefined,
				{
					operation: 'renewExpiringWebhooks',
					errorType: 'calendar_webhook_renewal_failure',
					webhookUrl
				}
			);
		}

		return summary;
	}

	/**
	 * Manually trigger a full resync for a user's calendar
	 * Useful for recovery or debugging
	 */
	async manualResync(
		userId: string,
		calendarId: string = 'primary',
		calendarSourceId?: string | null
	): Promise<{ success: boolean; processed: number; error?: string }> {
		try {
			console.log(`Manual resync triggered for user ${userId}, calendar ${calendarId}`);

			// Check if webhook channel exists
			const { data: channel } = await this.channelIdentityQuery(
				this.supabase.from('calendar_webhook_channels').select('*'),
				userId,
				calendarId,
				calendarSourceId
			).maybeSingle();

			if (!channel) {
				return {
					success: false,
					processed: 0,
					error: 'No webhook channel found for this user/calendar'
				};
			}

			// Perform full resync
			const processedCount = await this.performFullResync(
				userId,
				channel.calendar_id,
				channel.calendar_source_id
			);

			return {
				success: true,
				processed: processedCount
			};
		} catch (error: any) {
			console.error('Manual resync failed:', error);

			// Log manual resync error
			await this.errorLogger.logCalendarError(error, 'sync', calendarId, userId, {
				operation: 'manualResync',
				errorType: 'calendar_manual_resync_failure',
				calendarId
			});

			return {
				success: false,
				processed: 0,
				error: error.message || 'Manual resync failed'
			};
		}
	}

	/**
	 * Check webhook health and attempt to repair if needed
	 */
	async checkAndRepairWebhook(
		userId: string,
		calendarId: string = 'primary',
		webhookUrl?: string,
		calendarSourceId?: string | null
	): Promise<{ healthy: boolean; repaired: boolean; error?: string }> {
		try {
			const { data: channel } = await this.channelIdentityQuery(
				this.supabase.from('calendar_webhook_channels').select('*'),
				userId,
				calendarId,
				calendarSourceId
			).maybeSingle();

			if (!channel) {
				return { healthy: false, repaired: false, error: 'No webhook channel found' };
			}

			// Check if expired
			if (channel.expiration < Date.now()) {
				if (!webhookUrl) {
					return {
						healthy: false,
						repaired: false,
						error: 'Webhook expired and no URL provided for renewal'
					};
				}

				// Attempt an atomic renewal; registerWebhook preserves the old channel until the
				// replacement is persisted.
				const result = await this.registerWebhook(
					userId,
					webhookUrl,
					channel.calendar_id,
					channel.calendar_source_id
				);

				return {
					healthy: result.success,
					repaired: result.success,
					error: result.error
				};
			}

			// Check if sync token is valid by attempting a small sync
			try {
				const runtime = await this.resolveCalendarRuntime(
					userId,
					channel.calendar_id,
					channel.calendar_source_id
				);

				// Check with rate limiting protection
				await this.executeWithBackoff(() =>
					runtime.calendar.events.list({
						calendarId: runtime.providerCalendarId,
						syncToken: channel.sync_token || undefined,
						maxResults: 1
					})
				);

				return { healthy: true, repaired: false };
			} catch (error: any) {
				if (error.code === 410) {
					// Sync token expired, perform full resync
					await this.performFullResync(
						userId,
						channel.calendar_id,
						channel.calendar_source_id
					);
					return {
						healthy: true,
						repaired: true,
						error: 'Sync token was expired, performed full resync'
					};
				}

				// Log webhook health check sync error
				await this.errorLogger.logCalendarError(error, 'sync', calendarId, userId, {
					operation: 'checkAndRepairWebhook_syncTokenCheck',
					errorType: 'calendar_webhook_health_check_failure',
					calendarId,
					errorCode: error.code
				});

				throw error;
			}
		} catch (error: any) {
			console.error('Webhook health check failed:', error);

			// Log webhook health check error
			await this.errorLogger.logDatabaseError(
				error,
				'SELECT',
				'calendar_webhook_channels',
				userId,
				{
					operation: 'checkAndRepairWebhook',
					errorType: 'calendar_webhook_health_check_outer_failure',
					calendarId
				}
			);

			return {
				healthy: false,
				repaired: false,
				error: error.message || 'Health check failed'
			};
		}
	}
}
