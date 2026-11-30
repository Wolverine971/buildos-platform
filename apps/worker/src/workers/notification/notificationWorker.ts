// apps/worker/src/workers/notification/notificationWorker.ts
/**
 * Notification Worker - Processes notification delivery jobs
 *
 * Handles sending notifications via different channels:
 * - Browser push notifications
 * - In-app notifications
 * - Email (future)
 * - SMS (future)
 */

import { createServiceClient } from '@buildos/supabase-client';
import type {
	Database,
	EventType,
	NotificationChannel,
	NotificationDelivery,
	NotificationJobMetadata,
	NotificationJsonObject,
	NotificationStatus,
	PushPlatform,
	PushSubscription as PushSubscriptionType
} from '@buildos/shared-types';
import {
	getFallbackPayload,
	getNotificationString,
	isNotificationJsonObject,
	transformEventPayload,
	validateNotificationPayload
} from '@buildos/shared-types';
import { PermanentQueueError } from '../../lib/queueErrors.js';
import type { ProcessingJob } from '../../lib/supabaseQueue.js';
import { getErrorMessage, getErrorStatusCode } from '../../lib/utils/errors.js';
import webpush from 'web-push';
import { sendEmailNotification } from './emailAdapter.js';
import { buildExpoMessage, sendExpoPushNotification } from './expoPushAdapter.js';
import { sendSMSNotification } from './smsAdapter.js';
import { isNotificationSmsSendingEnabled } from '../../config/sms.js';
import { type Logger, createLogger, generateCorrelationId } from '@buildos/shared-utils';
import { checkUserPreferences } from './preferenceChecker.js';
import { getStaleBriefJobDecision } from '../brief/briefDateGuard.js';
import { DEFAULT_VAPID_SUBJECT } from '../../config/vapid';

// Persisted before an email/push call. A delivery found with this marker was
// interrupted mid-send (worker crash, or the outcome write failed), so the
// provider might already have accepted it. The replay settles it by channel:
//   - email: the email adapter and the web webhook already make a send
//     at-most-once per delivery (the `emails` row is claimed before Gmail and
//     an already-sent row is reused), so the replay goes back through them.
//   - push: there is no record of what the push service accepted, so it is
//     closed as failed and never re-sent. The in-app copy is a separate delivery.
// Either way the delivery leaves 'pending'; it must not be held forever.
const DISPATCH_IN_PROGRESS = 'external_dispatch_in_progress';
const DISPATCH_OUTCOME_UNKNOWN = 'interrupted: send outcome unknown, not re-sent';
const supabase = createServiceClient();
const logger = createLogger('worker:notification', supabase);

// =====================================================
// VAPID CONFIGURATION
// =====================================================

const VAPID_PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY;
const VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY;
const VAPID_SUBJECT = process.env.VAPID_SUBJECT || DEFAULT_VAPID_SUBJECT;
let pushNotificationsConfigured = false;

if (VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY) {
	try {
		webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
		pushNotificationsConfigured = true;
		logger.info('VAPID keys configured successfully');
	} catch (error) {
		logger.error('Invalid VAPID configuration - push notifications will not work', error);
	}
} else {
	logger.warn('VAPID keys not configured - push notifications will not work');
}

// =====================================================
// QUIET HOURS HELPERS (PUSH ONLY)
// =====================================================

function parseTimeToMinutes(value?: string | null): number | null {
	if (!value) {
		return null;
	}
	const parts = value.split(':');
	if (parts.length < 2) {
		return null;
	}
	const hours = Number(parts[0]);
	const minutes = Number(parts[1]);
	if (Number.isNaN(hours) || Number.isNaN(minutes)) {
		return null;
	}
	return hours * 60 + minutes;
}

function getLocalMinutes(timezone: string): number | null {
	try {
		const formatter = new Intl.DateTimeFormat('en-US', {
			timeZone: timezone,
			hour12: false,
			hour: '2-digit',
			minute: '2-digit'
		});
		const parts = formatter.formatToParts(new Date());
		const hourPart = parts.find((p) => p.type === 'hour');
		const minutePart = parts.find((p) => p.type === 'minute');
		if (!hourPart || !minutePart) {
			return null;
		}
		const hours = Number(hourPart.value);
		const minutes = Number(minutePart.value);
		if (Number.isNaN(hours) || Number.isNaN(minutes)) {
			return null;
		}
		return hours * 60 + minutes;
	} catch {
		return null;
	}
}

function isWithinQuietHours(
	currentMinutes: number,
	startMinutes: number,
	endMinutes: number
): boolean {
	if (startMinutes === endMinutes) {
		return false;
	}
	if (startMinutes < endMinutes) {
		return currentMinutes >= startMinutes && currentMinutes < endMinutes;
	}
	return currentMinutes >= startMinutes || currentMinutes < endMinutes;
}

async function isPushQuietHours(
	userId: string,
	preferences: {
		quiet_hours_enabled?: boolean | null;
		quiet_hours_start?: string | null;
		quiet_hours_end?: string | null;
	},
	jobLogger: Logger
): Promise<boolean> {
	if (!preferences.quiet_hours_enabled) {
		return false;
	}

	const startMinutes = parseTimeToMinutes(preferences.quiet_hours_start);
	const endMinutes = parseTimeToMinutes(preferences.quiet_hours_end);
	if (startMinutes === null || endMinutes === null) {
		return false;
	}

	const { data: user, error } = await supabase
		.from('users')
		.select('timezone')
		.eq('id', userId)
		.single();

	if (error) {
		jobLogger.warn('Failed to fetch user timezone for quiet hours check', {
			userId,
			error: error.message
		});
	}

	const timezone = user?.timezone || 'UTC';
	const currentMinutes = getLocalMinutes(timezone);
	if (currentMinutes === null) {
		return false;
	}

	const inQuietHours = isWithinQuietHours(currentMinutes, startMinutes, endMinutes);
	if (inQuietHours) {
		jobLogger.info('Push notification suppressed during quiet hours', {
			userId,
			timezone,
			quietHoursStart: preferences.quiet_hours_start,
			quietHoursEnd: preferences.quiet_hours_end
		});
	}

	return inQuietHours;
}

async function getBriefPayloadTimezone(
	payload: NotificationJsonObject,
	recipientUserId: string,
	jobLogger: Logger
): Promise<string> {
	const payloadTimezone = getNotificationString(payload, 'timezone');
	if (payloadTimezone) {
		return payloadTimezone;
	}

	const { data: user, error } = await supabase
		.from('users')
		.select('timezone')
		.eq('id', recipientUserId)
		.single();

	if (error) {
		jobLogger.warn('Failed to fetch user timezone for stale brief notification check', {
			recipientUserId,
			error: error.message
		});
	}

	return user?.timezone || 'UTC';
}

// =====================================================
// PAYLOAD TRANSFORMATION
// =====================================================

/**
 * Enrich delivery payload with transformed event data if needed
 * If payload already has title and body, use it as-is
 * Otherwise, transform the event payload
 *
 * @param delivery - The notification delivery to enrich
 * @param eventType - The event type from job metadata (fallback if event fetch fails)
 * @param jobLogger - Logger instance
 */
async function enrichDeliveryPayload(
	delivery: NotificationDelivery<NotificationJsonObject>,
	eventType: EventType,
	jobLogger: Logger
): Promise<NotificationDelivery> {
	// If payload already has valid title and body, check if event_type exists
	if (validateNotificationPayload(delivery.payload)) {
		// If event_type is already in payload, we're done
		if (delivery.payload.event_type) {
			jobLogger.debug(
				'Delivery already has valid payload with event_type, skipping transformation',
				{
					notificationDeliveryId: delivery.id,
					eventType: delivery.payload.event_type
				}
			);
			return { ...delivery, payload: delivery.payload };
		}

		// Payload is valid but missing event_type - add it from job metadata
		jobLogger.debug(
			'Delivery has valid payload but missing event_type, adding from job metadata',
			{
				notificationDeliveryId: delivery.id,
				eventType
			}
		);
		return {
			...delivery,
			payload: {
				...delivery.payload,
				event_type: eventType
			}
		};
	}

	// Get the event data to transform
	const { data: event, error } = await supabase
		.from('notification_events')
		.select('event_type, payload')
		.eq('id', delivery.event_id)
		.single();

	if (error || !event) {
		jobLogger.warn('Could not fetch event for transformation', {
			notificationEventId: delivery.event_id,
			notificationDeliveryId: delivery.id,
			error: error?.message,
			usingFallbackEventType: eventType
		});
		// Use fallback payload with event type from job metadata
		const fallbackPayload = getFallbackPayload(eventType);
		return {
			...delivery,
			payload: {
				// Keep lifecycle metadata (expiry, brief date/timezone) even when
				// the source event is unavailable. Fallback supplies display text.
				...delivery.payload,
				...fallbackPayload,
				event_type: eventType // Explicitly preserve event_type in fallback
			}
		};
	}

	try {
		// Transform event payload to notification payload
		if (!isNotificationJsonObject(event.payload)) {
			throw new TypeError('Notification event payload must be a JSON object');
		}
		const transformedPayload = transformEventPayload(
			event.event_type as EventType,
			event.payload
		);

		jobLogger.debug('Transformed event payload for delivery', {
			notificationDeliveryId: delivery.id,
			eventType: event.event_type
		});

		// Merge transformed payload with existing delivery payload
		// This preserves any channel-specific fields that were already set
		// IMPORTANT: Explicitly preserve event_type for preference checking
		return {
			...delivery,
			payload: {
				...transformedPayload,
				...delivery.payload, // Allow delivery payload to override if present
				event_type: event.event_type // Always preserve event_type from source event
			}
		};
	} catch (error) {
		jobLogger.error('Error transforming event payload', error, {
			notificationDeliveryId: delivery.id,
			eventType: event.event_type
		});
		// Use fallback payload
		const fallbackPayload = getFallbackPayload(event.event_type as EventType);
		return {
			...delivery,
			payload: {
				...fallbackPayload,
				...delivery.payload,
				event_type: event.event_type // Always preserve event_type from source event
			}
		};
	}
}

// =====================================================
// CHANNEL ADAPTERS
// =====================================================

interface DeliveryResult {
	success: boolean;
	external_id?: string;
	error?: string;
	outcome?: 'sent' | 'queued' | 'deferred';
	deferred_until?: string;
}

async function getUnreadPushCount(
	recipientUserId: string,
	jobLogger: Logger
): Promise<number | null> {
	try {
		const { count, error } = await supabase
			.from('notification_deliveries')
			.select('id', { count: 'exact', head: true })
			.eq('recipient_user_id', recipientUserId)
			.eq('channel', 'push')
			.in('status', ['pending', 'sent', 'delivered'])
			.is('failed_at', null)
			.is('opened_at', null);

		if (error) {
			jobLogger.warn('Failed to fetch unread push count', {
				recipientUserId,
				error: error.message
			});
			return null;
		}

		if (typeof count !== 'number') {
			return null;
		}

		return Math.max(0, count);
	} catch (error) {
		jobLogger.warn('Unexpected error fetching unread push count', {
			recipientUserId,
			error: getErrorMessage(error)
		});
		return null;
	}
}

/**
 * Record that a push subscription just received a notification. Never fails the delivery:
 * the notification was already sent.
 */
async function markPushSubscriptionUsed(subscriptionId: string, pushLogger: Logger): Promise<void> {
	const { error: updateError } = await supabase
		.from('push_subscriptions')
		.update({ last_used_at: new Date().toISOString() })
		.eq('id', subscriptionId);

	if (updateError) {
		pushLogger.warn('Failed to update push subscription last_used_at', {
			subscriptionId,
			error: updateError.message
		});
	}
}

/**
 * Deactivate a subscription whose device is gone (web-push 410/404, Expo DeviceNotRegistered)
 * so `emit_notification_event` stops creating deliveries for it.
 */
async function deactivatePushSubscription(
	subscriptionId: string,
	pushLogger: Logger
): Promise<void> {
	const { error: deactivateError } = await supabase
		.from('push_subscriptions')
		.update({ is_active: false })
		.eq('id', subscriptionId);

	if (deactivateError) {
		pushLogger.error('Failed to deactivate expired push subscription', deactivateError, {
			subscriptionId,
			warning: 'Subscription will be retried on next notification'
		});
		// Return anyway - the subscription is dead
	}
}

/**
 * Send a push notification to a native app install (iPhone/Android) through Expo.
 *
 * Same delivery row, same title/body/data as the web-push path; Expo's ticket replaces the
 * HTTP status for "this device is gone".
 */
async function sendExpoPushDelivery(
	delivery: NotificationDelivery,
	pushSubscription: PushSubscriptionType,
	pushLogger: Logger
): Promise<DeliveryResult> {
	const expoLogger = pushLogger.child('expo');

	try {
		expoLogger.debug('Sending Expo push notification', {
			notificationDeliveryId: delivery.id,
			recipientUserId: delivery.recipient_user_id,
			subscriptionId: pushSubscription.id,
			platform: pushSubscription.platform
		});

		const unreadPushCount = await getUnreadPushCount(delivery.recipient_user_id, expoLogger);
		const message = buildExpoMessage(delivery, pushSubscription.endpoint, unreadPushCount);
		const result = await sendExpoPushNotification(message);

		if (result.ok) {
			await markPushSubscriptionUsed(pushSubscription.id, expoLogger);

			expoLogger.info('Expo push notification sent successfully', {
				notificationDeliveryId: delivery.id,
				subscriptionId: pushSubscription.id,
				ticketId: result.ticketId
			});

			return { success: true, external_id: result.ticketId ?? undefined };
		}

		if (result.deviceGone) {
			expoLogger.warn('Expo push device no longer registered', {
				notificationDeliveryId: delivery.id,
				subscriptionId: pushSubscription.id,
				code: result.code
			});

			await deactivatePushSubscription(pushSubscription.id, expoLogger);

			return {
				success: false,
				error: 'Push subscription expired or not found'
			};
		}

		expoLogger.error('Expo push notification failed', new Error(result.error), {
			notificationDeliveryId: delivery.id,
			subscriptionId: pushSubscription.id,
			code: result.code
		});

		return { success: false, error: result.error };
	} catch (error) {
		expoLogger.error('Expo push notification failed', error, {
			notificationDeliveryId: delivery.id,
			subscriptionId: pushSubscription.id
		});

		return {
			success: false,
			error: getErrorMessage(error, 'Unknown Expo push notification error')
		};
	}
}

/**
 * Send browser push notification
 */
async function sendPushNotification(
	delivery: NotificationDelivery,
	pushSubscription: PushSubscriptionType,
	jobLogger: Logger
): Promise<DeliveryResult> {
	const pushLogger = jobLogger.child('push');

	// Native app installs register through Expo instead of a browser push service.
	if (pushSubscription.provider === 'expo') {
		return sendExpoPushDelivery(delivery, pushSubscription, pushLogger);
	}

	try {
		if (!pushNotificationsConfigured) {
			throw new Error('VAPID keys not configured');
		}

		// The DB CHECK requires both keys for web_push rows; guard for the type system.
		if (!pushSubscription.p256dh_key || !pushSubscription.auth_key) {
			throw new Error('Push subscription is missing encryption keys');
		}

		// Format push subscription object
		const subscription = {
			endpoint: pushSubscription.endpoint,
			keys: {
				p256dh: pushSubscription.p256dh_key,
				auth: pushSubscription.auth_key
			}
		};

		pushLogger.debug('Sending push notification', {
			notificationDeliveryId: delivery.id,
			recipientUserId: delivery.recipient_user_id,
			subscriptionId: pushSubscription.id
		});

		const unreadPushCount = await getUnreadPushCount(delivery.recipient_user_id, pushLogger);

		// Format notification payload
		// Note: payload is guaranteed to have title and body by enrichDeliveryPayload
		const payload = JSON.stringify({
			title: delivery.payload.title,
			body: delivery.payload.body,
			icon:
				delivery.payload.icon_url || '/AppImages/android/android-launchericon-192-192.png',
			badge: '/AppImages/android/android-launchericon-96-96.png',
			badge_count: unreadPushCount ?? 1,
			tag: delivery.payload.tag || delivery.payload.event_type || 'notification',
			requireInteraction: delivery.payload.priority === 'urgent',
			data: {
				url: delivery.payload.action_url,
				event_id: delivery.event_id,
				delivery_id: delivery.id,
				...delivery.payload.data
			}
		});

		// Send notification
		await webpush.sendNotification(subscription, payload, {
			TTL: 60 * 60 * 24, // 24 hours
			urgency: delivery.payload.priority === 'urgent' ? 'high' : 'normal'
		});

		// Update last_used_at for push subscription
		await markPushSubscriptionUsed(pushSubscription.id, pushLogger);

		pushLogger.info('Push notification sent successfully', {
			notificationDeliveryId: delivery.id,
			subscriptionId: pushSubscription.id
		});

		return { success: true };
	} catch (error) {
		const statusCode = getErrorStatusCode(error);
		// Handle subscription expiration
		if (statusCode === 410 || statusCode === 404) {
			pushLogger.warn('Push subscription expired or not found', {
				notificationDeliveryId: delivery.id,
				subscriptionId: pushSubscription.id,
				statusCode
			});

			// Subscription expired - deactivate it
			await deactivatePushSubscription(pushSubscription.id, pushLogger);

			return {
				success: false,
				error: 'Push subscription expired or not found'
			};
		}

		pushLogger.error('Push notification failed', error, {
			notificationDeliveryId: delivery.id,
			subscriptionId: pushSubscription.id
		});

		return {
			success: false,
			error: getErrorMessage(error, 'Unknown push notification error')
		};
	}
}

/**
 * Send in-app notification (insert into existing notification system)
 */
async function sendInAppNotification(
	delivery: NotificationDelivery,
	jobLogger: Logger
): Promise<DeliveryResult> {
	const inAppLogger = jobLogger.child('in_app');

	try {
		inAppLogger.debug('Creating in-app notification', {
			notificationDeliveryId: delivery.id,
			recipientUserId: delivery.recipient_user_id
		});

		// Insert into existing user_notifications table
		// Note: user_notifications schema doesn't have metadata column
		// Schema: id, user_id, type, title, message, priority, action_url, delivery_id, event_id, read_at, dismissed_at, expires_at, created_at
		// Note: payload is guaranteed to have title and body by enrichDeliveryPayload
		const { error } = await supabase.from('user_notifications').insert({
			delivery_id: delivery.id,
			event_id: delivery.event_id,
			user_id: delivery.recipient_user_id,
			type: delivery.payload.type || 'info',
			title: delivery.payload.title,
			message: delivery.payload.body,
			priority: delivery.payload.priority || 'normal',
			action_url: delivery.payload.action_url || undefined,
			event_type: delivery.payload.event_type || undefined,
			expires_at: delivery.payload.expires_at || undefined
		});

		if (error) {
			// Unique violation on uq_user_notifications_delivery_id: a prior
			// attempt already inserted this notification (crash-after-insert
			// retry). The notification exists — treat as success.
			if (error.code === '23505') {
				inAppLogger.info('In-app notification already exists for delivery, skipping', {
					notificationDeliveryId: delivery.id
				});
				return { success: true };
			}
			throw error;
		}

		inAppLogger.info('In-app notification created successfully', {
			notificationDeliveryId: delivery.id,
			recipientUserId: delivery.recipient_user_id
		});

		return { success: true };
	} catch (error) {
		inAppLogger.error('In-app notification failed', error, {
			notificationDeliveryId: delivery.id,
			recipientUserId: delivery.recipient_user_id
		});

		return {
			success: false,
			error: getErrorMessage(error, 'Unknown in-app notification error')
		};
	}
}

/**
 * Route notification to appropriate channel adapter
 */
async function sendNotification(
	channel: NotificationChannel,
	delivery: NotificationDelivery,
	jobLogger: Logger
): Promise<DeliveryResult> {
	switch (channel) {
		case 'push': {
			// Get push subscription
			if (!delivery.channel_identifier) {
				return {
					success: false,
					error: 'Push subscription endpoint missing'
				};
			}

			const { data: pushSubs, error } = await supabase
				.from('push_subscriptions')
				.select('*')
				.eq('user_id', delivery.recipient_user_id)
				.eq('endpoint', delivery.channel_identifier)
				.eq('is_active', true)
				.order('created_at', { ascending: false }); // Use most recent

			if (error) {
				jobLogger.warn('Error querying push subscriptions', {
					notificationDeliveryId: delivery.id,
					recipientUserId: delivery.recipient_user_id,
					error: error.message
				});
				return {
					success: false,
					error: 'Error querying push subscriptions'
				};
			}

			if (!pushSubs || pushSubs.length === 0) {
				jobLogger.warn('Push subscription not found or inactive', {
					notificationDeliveryId: delivery.id,
					recipientUserId: delivery.recipient_user_id
				});
				return {
					success: false,
					error: 'Push subscription not found or inactive'
				};
			}

			// Use the most recent subscription if multiple exist
			const pushSub = pushSubs[0];

			// Log warning if duplicates detected
			if (pushSubs.length > 1) {
				jobLogger.warn('Multiple active push subscriptions found for same endpoint', {
					count: pushSubs.length,
					endpoint: delivery.channel_identifier,
					subscriptionIds: pushSubs.map((s) => s.id)
				});
				// TODO: Deactivate older duplicates (cleanup job)
			}

			// Convert database type to match interface
			const subscription: PushSubscriptionType = {
				...pushSub,
				created_at: pushSub.created_at || new Date().toISOString(),
				last_used_at: pushSub.last_used_at || undefined,
				user_agent: pushSub.user_agent || undefined,
				is_active: pushSub.is_active || false,
				// Rows from before native apps carry the column defaults ('web_push' / 'web').
				provider: pushSub.provider === 'expo' ? 'expo' : 'web_push',
				platform: pushSub.platform as PushPlatform
			};

			return sendPushNotification(delivery, subscription, jobLogger);
		}

		case 'in_app':
			return sendInAppNotification(delivery, jobLogger);

		case 'email':
			return sendEmailNotification(delivery, jobLogger);

		case 'sms':
			return sendSMSNotification(delivery, jobLogger);

		default:
			jobLogger.error('Unknown notification channel', undefined, {
				channel,
				notificationDeliveryId: delivery.id
			});
			return {
				success: false,
				error: `Unknown notification channel: ${channel}`
			};
	}
}

// =====================================================
// WORKER PROCESSOR
// =====================================================

/**
 * Process a single notification job
 */
export async function processNotification(
	job: ProcessingJob<NotificationJobMetadata>
): Promise<void> {
	const { delivery_id, channel } = job.data ?? {};
	if (
		typeof delivery_id !== 'string' ||
		!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(delivery_id)
	) {
		throw new PermanentQueueError(
			'invalid_job_payload',
			'Notification job requires a delivery UUID'
		);
	}

	// Extract or generate correlation ID for tracking across systems
	const correlationId = job.data.correlationId || generateCorrelationId();

	// Create child logger with correlation ID and job context
	const jobLogger = logger.child('process', {
		correlationId,
		jobId: job.id,
		notificationDeliveryId: delivery_id,
		channel
	});

	jobLogger.info('Processing notification job', {
		attempts: job.attempts
	});

	// True once this run has written the delivery outcome (attempt count + status).
	// The catch-path cleanup must not write a second time or attempts double-count.
	let deliveryOutcomeRecorded = false;
	let preserveDeliveryAttempts = true;
	let claimedDispatch = false;

	try {
		// Get delivery record
		const { data: delivery, error: fetchError } = await supabase
			.from('notification_deliveries')
			.select(
				'*, users!notification_deliveries_recipient_user_id_fkey!inner(deletion_status)'
			)
			.eq('id', delivery_id)
			.eq('recipient_user_id', job.userId)
			.maybeSingle();
		if (fetchError)
			throw new Error(`Failed to read notification delivery: ${fetchError.message}`);
		if (!delivery) return;
		if (channel !== delivery.channel)
			throw new PermanentQueueError(
				'notification_channel_mismatch',
				'Delivery channel differs from queue metadata'
			);
		const dispatchInProgress = delivery.last_error === DISPATCH_IN_PROGRESS;
		// Define final states that should not be retried.
		// 'failed' is terminal-only: retryable failures return the delivery to
		// 'pending' so a queue retry actually re-sends.
		const FINAL_STATES: NotificationStatus[] = [
			'cancelled',
			'sent',
			'delivered',
			'clicked',
			'opened', // User already saw it
			'failed', // Attempts exhausted (or terminally failed by an adapter)
			'bounced' // Hard bounce, don't retry
		];

		// Skip if already in a final state
		if (FINAL_STATES.includes(delivery.status as NotificationStatus)) {
			jobLogger.info('Delivery already in final state, skipping', {
				status: delivery.status
			});
			return;
		}

		if (dispatchInProgress && delivery.channel !== 'email') {
			// preserveDeliveryAttempts is still true: a failed write here retries
			// this settlement without the catch path reopening the delivery.
			const { error, count } = await supabase
				.from('notification_deliveries')
				.update(
					{
						status: 'failed',
						failed_at: new Date().toISOString(),
						last_error: DISPATCH_OUTCOME_UNKNOWN,
						updated_at: new Date().toISOString()
					},
					{ count: 'exact' }
				)
				.eq('id', delivery_id)
				.eq('status', delivery.status)
				.eq('last_error', DISPATCH_IN_PROGRESS);
			if (error)
				throw new Error(`Failed to close interrupted notification: ${error.message}`);
			if (count === 1) {
				deliveryOutcomeRecorded = true;
				jobLogger.error('Interrupted notification closed without re-sending', undefined, {
					notificationDeliveryId: delivery_id,
					channel: delivery.channel
				});
			}
			return;
		}
		if (dispatchInProgress)
			jobLogger.warn('Replaying interrupted email through its sent-record check', {
				notificationDeliveryId: delivery_id
			});
		preserveDeliveryAttempts = false;

		const cancelDelivery = async (reason: string): Promise<void> => {
			// A policy cancellation is not a provider attempt. Failed persistence
			// must fail the queue job, otherwise it leaves a permanently pending row.
			preserveDeliveryAttempts = true;
			const cancel = supabase
				.from('notification_deliveries')
				.update(
					{
						status: 'cancelled',
						failed_at: null,
						last_error: reason,
						updated_at: new Date().toISOString()
					},
					{ count: 'exact' }
				)
				.eq('id', delivery_id)
				.eq('status', delivery.status);
			const { error, count } = await (delivery.last_error === null
				? cancel.is('last_error', null)
				: cancel.eq('last_error', delivery.last_error));
			if (error) throw new Error(`Failed to cancel notification: ${error.message}`);
			if (count === 0) throw new Error('Delivery changed before cancellation; retrying');
			deliveryOutcomeRecorded = true;
		};

		if (delivery.users.deletion_status) {
			await cancelDelivery('cancelled: recipient_deleting');
			return;
		}
		if (delivery.channel === 'sms') {
			preserveDeliveryAttempts = true;
			if (!(await isNotificationSmsSendingEnabled(supabase))) {
				await cancelDelivery('cancelled: sms_disabled');
				return;
			}
			preserveDeliveryAttempts = false;
		}

		// Skip if max attempts exceeded
		const maxAttempts = delivery.max_attempts || 3;
		const currentAttempts = delivery.attempts || 0;
		if (currentAttempts >= maxAttempts) {
			jobLogger.warn('Max attempts exceeded, marking as failed', {
				currentAttempts,
				maxAttempts
			});
			const { error: maxAttemptsError } = await supabase
				.from('notification_deliveries')
				.update({
					status: 'failed',
					failed_at: new Date().toISOString(),
					last_error: `Exceeded maximum attempts (${maxAttempts})`,
					updated_at: new Date().toISOString()
				})
				.eq('id', delivery_id);

			if (maxAttemptsError) {
				jobLogger.error(
					'Failed to mark delivery as failed after max attempts',
					maxAttemptsError,
					{
						notificationDeliveryId: delivery_id,
						currentAttempts,
						maxAttempts
					}
				);
				// Still return - we shouldn't retry after max attempts even if update fails
			}
			return;
		}

		// Validate required fields before processing
		if (!delivery.event_id) {
			jobLogger.error('Delivery missing required event_id', undefined, {
				notificationDeliveryId: delivery_id,
				deliveryData: {
					id: delivery.id,
					recipient_user_id: delivery.recipient_user_id,
					channel: delivery.channel
				}
			});
			throw new Error(
				`Delivery ${delivery_id} missing required event_id - cannot process notification`
			);
		}

		// Send notification (status will be updated after send completes)
		const pendingDelivery: NotificationDelivery<NotificationJsonObject> = {
			...delivery,
			channel: delivery.channel as NotificationChannel,
			status: delivery.status as NotificationStatus,
			payload: isNotificationJsonObject(delivery.payload) ? delivery.payload : {},
			event_id: delivery.event_id, // Required field, validated above
			subscription_id: delivery.subscription_id || undefined,
			attempts: delivery.attempts || 0,
			max_attempts: delivery.max_attempts || 3,
			channel_identifier: delivery.channel_identifier || undefined,
			sent_at: delivery.sent_at || undefined,
			delivered_at: delivery.delivered_at || undefined,
			opened_at: delivery.opened_at || undefined,
			clicked_at: delivery.clicked_at || undefined,
			failed_at: delivery.failed_at || undefined,
			last_error: delivery.last_error || undefined,
			external_id: delivery.external_id || undefined,
			tracking_id: delivery.tracking_id || undefined,
			created_at: delivery.created_at || new Date().toISOString(),
			updated_at: delivery.updated_at || new Date().toISOString()
		};

		// Enrich payload with transformed event data if needed
		// Pass event_type from job metadata as fallback (with payload fallback for legacy jobs)
		const payloadEventType =
			typeof pendingDelivery.payload.event_type === 'string'
				? pendingDelivery.payload.event_type
				: undefined;
		const fallbackEventType = (job.data.event_type || payloadEventType || 'brief.completed') as
			| EventType
			| string;
		const typedDelivery = await enrichDeliveryPayload(
			pendingDelivery,
			fallbackEventType as EventType,
			jobLogger
		);

		// Validate that we have a proper payload after transformation
		if (!validateNotificationPayload(typedDelivery.payload)) {
			jobLogger.error('Invalid payload after transformation', undefined, {
				payloadKeys: Object.keys(typedDelivery.payload ?? {})
			});
			throw new Error('Invalid notification payload: missing or empty title/body');
		}

		const attemptNumber = (delivery.attempts || 0) + 1;
		const totalAttempts = delivery.max_attempts || 3;

		const eventType = typedDelivery.payload.event_type || 'unknown';
		const expiresAt = getNotificationString(typedDelivery.payload, 'expires_at');
		if (delivery.channel === 'sms' && expiresAt && Date.parse(expiresAt) <= Date.now()) {
			await cancelDelivery('cancelled: expired');
			return;
		}

		// Suppress missed daily brief notifications from downtime instead of backfilling them.
		if (eventType === 'brief.completed' || eventType === 'brief.failed') {
			const briefDate = getNotificationString(typedDelivery.payload, 'brief_date');

			if (briefDate) {
				const timezone = await getBriefPayloadTimezone(
					typedDelivery.payload,
					typedDelivery.recipient_user_id,
					jobLogger
				);
				const staleBriefDecision = getStaleBriefJobDecision({
					briefDate,
					timezone
				});

				if (staleBriefDecision.shouldSkip) {
					jobLogger.info('Notification cancelled - stale daily brief date', {
						briefDate,
						timezone,
						reason: staleBriefDecision.reason,
						channel,
						eventType
					});

					await cancelDelivery(`Cancelled: ${staleBriefDecision.reason}`);

					return;
				}
			} else {
				jobLogger.warn(
					'Brief notification payload missing brief_date; cannot check staleness',
					{
						notificationDeliveryId: delivery_id,
						channel,
						eventType
					}
				);
			}
		}

		// ✅ CHECK USER PREFERENCES BEFORE SENDING
		// Preferences may have changed since the delivery was queued
		const prefCheck = await checkUserPreferences(
			typedDelivery.recipient_user_id,
			eventType,
			channel,
			jobLogger
		);

		if (!prefCheck.allowed) {
			jobLogger.info('Notification cancelled - user preferences do not allow', {
				reason: prefCheck.reason,
				channel,
				eventType
			});

			await cancelDelivery(`Cancelled: ${prefCheck.reason}`);
			return;
		}

		// Push quiet hours enforcement (skip sending during quiet hours)
		if (
			channel === 'push' &&
			prefCheck.preferences?.quiet_hours_enabled &&
			(await isPushQuietHours(
				typedDelivery.recipient_user_id,
				prefCheck.preferences,
				jobLogger
			))
		) {
			await cancelDelivery('Cancelled: push quiet hours');
			return;
		}

		jobLogger.info('Sending notification', {
			attemptNumber,
			totalAttempts,
			channel
		});

		if (channel === 'email' || channel === 'push') {
			preserveDeliveryAttempts = true;
			const claim = supabase
				.from('notification_deliveries')
				.update({ last_error: DISPATCH_IN_PROGRESS }, { count: 'exact' })
				.eq('id', delivery_id)
				.eq('status', 'pending')
				.eq('attempts', currentAttempts);
			const { error, count } = await (delivery.last_error === null
				? claim.is('last_error', null)
				: claim.eq('last_error', delivery.last_error));
			if (error || count !== 1)
				throw new Error(
					`Failed to claim notification dispatch: ${error?.message ?? 'delivery changed'}`
				);
			claimedDispatch = true;
			preserveDeliveryAttempts = false;
		}

		const startTime = Date.now();
		const result = await sendNotification(channel, typedDelivery, jobLogger);
		const durationMs = Date.now() - startTime;
		if (claimedDispatch) preserveDeliveryAttempts = true;

		if (result.outcome === 'deferred') {
			preserveDeliveryAttempts = true;
			const deferredMs = Date.parse(result.deferred_until ?? '');
			if (!Number.isFinite(deferredMs) || deferredMs <= Date.now()) {
				throw new Error('SMS deferral requires a future quiet-hours end');
			}
			const deferredUntil = new Date(deferredMs).toISOString();
			const expiresAt = getNotificationString(typedDelivery.payload, 'expires_at');
			const briefDate = getNotificationString(typedDelivery.payload, 'brief_date');
			let staleAtResume = false;
			if ((eventType === 'brief.completed' || eventType === 'brief.failed') && briefDate) {
				const timezone = await getBriefPayloadTimezone(
					typedDelivery.payload,
					typedDelivery.recipient_user_id,
					jobLogger
				);
				staleAtResume = getStaleBriefJobDecision({
					briefDate,
					timezone,
					now: new Date(deferredMs)
				}).shouldSkip;
			}
			if ((expiresAt && Date.parse(expiresAt) <= deferredMs) || staleAtResume) {
				await cancelDelivery('cancelled: stale_after_quiet_hours');
				return;
			}
			// The delivery stays pending; the queue owns its scheduled time. Creating
			// one deduplicated future job avoids a two-write delivery/queue transaction.
			// An enqueue failure retries this job without consuming a delivery attempt.
			const { data: deferredJobId, error: deferError } = await supabase.rpc('add_queue_job', {
				p_user_id: delivery.recipient_user_id,
				p_job_type: 'send_notification',
				p_metadata: { ...job.data, delivery_id, channel: delivery.channel, correlationId },
				p_scheduled_for: deferredUntil,
				p_dedup_key: `notification-deferred:${delivery_id}:${deferredUntil}`
			});
			if (deferError || !deferredJobId)
				throw new Error(
					`Failed to defer notification: ${deferError?.message ?? 'no queue job returned'}`
				);
			jobLogger.info('SMS deferred until quiet hours end', { deferredUntil, deferredJobId });
			return;
		}

		// Update delivery record with the outcome of this attempt.
		// Retry policy: the QUEUE owns retry scheduling. A retryable failure puts
		// the delivery back to 'pending' (so the queue retry re-sends); 'failed'
		// is reserved for the final exhausted attempt.
		const nextAttempts = currentAttempts + 1;
		const attemptsExhausted = nextAttempts >= maxAttempts;

		const updateData: Database['public']['Tables']['notification_deliveries']['Update'] = {
			attempts: nextAttempts,
			...(claimedDispatch ? { last_error: null } : {}),
			updated_at: new Date().toISOString()
		};

		if (result.success) {
			const isQueuedForProvider = result.outcome === 'queued';
			updateData.status = isQueuedForProvider ? 'pending' : 'sent';
			if (isQueuedForProvider) {
				updateData.sent_at = null;
				updateData.delivered_at = null;
				updateData.failed_at = null;
				updateData.last_error = null;
			} else {
				updateData.sent_at = new Date().toISOString();
			}
			if (result.external_id) {
				updateData.external_id = result.external_id;
			}

			jobLogger.info(
				isQueuedForProvider
					? 'Notification queued for provider delivery'
					: 'Notification sent successfully',
				{
					durationMs,
					externalId: result.external_id
				}
			);
		} else if (attemptsExhausted) {
			updateData.status = 'failed';
			updateData.failed_at = new Date().toISOString();
			updateData.last_error = result.error || 'Notification delivery failed';

			jobLogger.error('Notification send failed; attempts exhausted', undefined, {
				durationMs,
				error: result.error,
				attempts: nextAttempts,
				maxAttempts
			});
		} else {
			updateData.status = 'pending';
			updateData.last_error = result.error || 'Notification delivery failed';

			jobLogger.warn('Notification send failed; queue retry will re-send', {
				durationMs,
				error: result.error,
				attempts: nextAttempts,
				maxAttempts
			});
		}

		// Use optimistic locking to prevent race conditions
		const currentStatus = delivery.status;

		const { error: updateError, count } = await supabase
			.from('notification_deliveries')
			.update(updateData, { count: 'exact' })
			.eq('id', delivery_id)
			.eq('status', currentStatus) // Optimistic lock - ensure status hasn't changed
			.eq('attempts', currentAttempts); // Verify attempts match

		if (updateError) {
			jobLogger.fatal('CRITICAL: Failed to update delivery status', updateError, {
				updateData,
				warning: 'This may cause duplicate sends!'
			});
			// Still throw to mark job as failed, but the notification was already sent
			throw new Error(`Failed to update delivery status: ${updateError.message}`);
		}

		if (count === 0) {
			jobLogger.warn('Optimistic lock failed - delivery state changed during processing', {
				expectedStatus: currentStatus,
				expectedAttempts: currentAttempts,
				warning: 'Another worker may have processed this delivery concurrently'
			});
			// Don't throw - notification may have already been sent by other worker
			return;
		}

		deliveryOutcomeRecorded = true;

		jobLogger.debug('Updated delivery status', {
			newStatus: updateData.status,
			attempts: updateData.attempts
		});

		// Throw on failure so the queue schedules a retry (with backoff). If this
		// was the final attempt the delivery is already terminal 'failed'; any
		// residual queue retry short-circuits at FINAL_STATES.
		if (!result.success) {
			throw new Error(result.error);
		}

		// Success - job will be marked complete by the queue
	} catch (error) {
		jobLogger.error('Error processing notification job', error);

		// Record the failed attempt ONLY if this run didn't already write the
		// delivery outcome (e.g. the adapter threw before the main update ran).
		// The main path already counted the attempt for provider failures —
		// writing again here is what used to double-increment `attempts`.
		if (!deliveryOutcomeRecorded && !preserveDeliveryAttempts) {
			try {
				const { data: currentDelivery } = await supabase
					.from('notification_deliveries')
					.select('status, attempts, max_attempts, last_error')
					.eq('id', delivery_id)
					.eq('recipient_user_id', job.userId)
					.maybeSingle();

				// Never touch terminal deliveries; 'failed' is terminal now.
				const CLEANUP_EXCLUDED_STATES: NotificationStatus[] = [
					'cancelled',
					'sent',
					'delivered',
					'clicked',
					'opened', // User already saw it
					'failed', // Terminal - another writer already exhausted it
					'bounced' // Hard bounce, don't update
				];

				if (
					currentDelivery &&
					(claimedDispatch || currentDelivery.last_error !== DISPATCH_IN_PROGRESS) &&
					!CLEANUP_EXCLUDED_STATES.includes(currentDelivery.status as NotificationStatus)
				) {
					const cleanupAttempts = currentDelivery.attempts || 0;
					const cleanupMax = currentDelivery.max_attempts || 3;
					const cleanupNext = cleanupAttempts + 1;
					const cleanupExhausted = cleanupNext >= cleanupMax;

					const cleanup = supabase
						.from('notification_deliveries')
						.update(
							{
								status: cleanupExhausted ? 'failed' : 'pending',
								...(cleanupExhausted
									? { failed_at: new Date().toISOString() }
									: {}),
								last_error: getErrorMessage(error),
								attempts: cleanupNext,
								updated_at: new Date().toISOString()
							},
							{ count: 'exact' }
						)
						.eq('id', delivery_id)
						.eq('status', currentDelivery.status) // Optimistic lock
						.eq('attempts', cleanupAttempts);
					const { error: updateError, count } = await (currentDelivery.last_error === null
						? cleanup.is('last_error', null)
						: cleanup.eq('last_error', currentDelivery.last_error));

					if (updateError) {
						jobLogger.error('Could not record failed attempt', updateError);
					} else if (count === 0) {
						jobLogger.warn(
							'Optimistic lock failed in cleanup - delivery state changed',
							{
								deliveryId: delivery_id,
								expectedStatus: currentDelivery.status
							}
						);
					} else {
						jobLogger.info('Recorded failed attempt after error', {
							attemptNumber: cleanupNext,
							terminal: cleanupExhausted
						});
					}
				}
			} catch (cleanupError) {
				jobLogger.error('Could not record failed attempt', cleanupError);
			}
		}

		throw error;
	}
}
