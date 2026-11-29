// apps/worker/src/workers/dailySmsWorker.ts
/**
 * ⚠️ DORMANT CHANNEL — SMS is staged but NOT integrated (2026-07-23 audit).
 * Before enabling, fix the findings in
 * docs/operations/worker/queue-architecture-audit-verification-2026-07-23.md:
 * N2 (schedules the WRONG local day — cron fires 00:00 UTC and computes "today"
 * in the user's timezone at that instant, so US users only get post-8PM
 * reminders).
 *
 * Daily SMS Worker - Phase 2 with LLM Message Generation
 *
 * Processes daily SMS scheduling jobs for calendar event reminders.
 * - Fetches calendar events for the user's day
 * - Filters events that need SMS reminders
 * - Generates intelligent messages via LLM (DeepSeek)
 * - Creates scheduled_sms_messages records
 * - Queues send_sms jobs for scheduled times
 */

import { PermanentQueueError } from '../lib/queueErrors';
import { supabase } from '../lib/supabase';
import type { LegacyJob } from './shared/jobAdapter';
import { fromZonedTime, toZonedTime } from 'date-fns-tz';
import { addMinutes, format, isBefore, parseISO } from 'date-fns';
import { type EventContext, SMSMessageGenerator } from '../lib/services/smsMessageGenerator';
import { smsMetricsService } from '@buildos/shared-utils';
import { SMS_SENDING_DISABLED_REASON, SMS_SENDING_ENABLED } from '../config/sms';

export interface DailySMSJobData {
	userId: string;
	date: string; // YYYY-MM-DD
	timezone: string;
	leadTimeMinutes: number;
	// Manual trigger flags
	skipQuietHours?: boolean;
	skipDailyLimit?: boolean;
	manualTrigger?: boolean;
	triggeredBy?: string;
}

/**
 * Process daily SMS scheduling job
 */
export async function processDailySMS(job: LegacyJob<DailySMSJobData>) {
	const { userId, date, timezone, leadTimeMinutes } = job.data;
	if (!SMS_SENDING_ENABLED) {
		console.log(`⏭️ [DailySMS] ${SMS_SENDING_DISABLED_REASON}`);
		return { success: true, scheduled_count: 0, message: SMS_SENDING_DISABLED_REASON };
	}

	if (
		typeof date !== 'string' ||
		!/^\d{4}-\d{2}-\d{2}$/.test(date) ||
		!Number.isFinite(parseISO(date).getTime()) ||
		!Number.isInteger(leadTimeMinutes) ||
		leadTimeMinutes < 0
	) {
		throw new PermanentQueueError(
			'invalid_job_payload',
			'Daily SMS requires a calendar date and a nonnegative lead time in minutes'
		);
	}

	console.log(`📱 [DailySMS] Processing for user ${userId}, date ${date}, timezone ${timezone}`);

	try {
		// Update progress
		await job.updateProgress({
			current: 1,
			total: 5,
			message: 'Fetching user preferences and calendar events'
		});

		// ALWAYS fetch user's timezone from users table (centralized source of truth)
		const { data: user, error: userError } = await supabase
			.from('users')
			.select('timezone, deletion_status')
			.eq('id', userId)
			.maybeSingle();
		if (userError) throw userError;
		if (!user || user.deletion_status)
			return { success: true, scheduled_count: 0, message: 'Account inactive' };
		const userTimezone = user.timezone || timezone || 'UTC';
		try {
			new Intl.DateTimeFormat('en', { timeZone: userTimezone });
		} catch {
			throw new PermanentQueueError('invalid_job_payload', 'Invalid daily SMS timezone');
		}

		// Get user SMS preferences
		const { data: smsPrefs, error: prefsError } = await supabase
			.from('user_sms_preferences')
			.select('*')
			.eq('user_id', userId)
			.maybeSingle();

		if (prefsError) throw prefsError;
		if (
			smsPrefs?.phone_verified !== true ||
			!smsPrefs.phone_number ||
			smsPrefs.opted_out === true ||
			smsPrefs.event_reminders_enabled !== true
		) {
			return {
				success: true,
				scheduled_count: 0,
				message: 'User not eligible for SMS reminders'
			};
		}

		const localDay = (timestamp: Date) =>
			format(toZonedTime(timestamp, userTimezone), 'yyyy-MM-dd');
		const currentCount =
			smsPrefs.daily_count_reset_at &&
			localDay(parseISO(smsPrefs.daily_count_reset_at)) === localDay(new Date())
				? (smsPrefs.daily_sms_count ?? 0)
				: 0;
		const remaining =
			job.data.skipDailyLimit === true
				? Infinity
				: (smsPrefs.daily_sms_limit ?? 10) - currentCount;
		const startUTC = fromZonedTime(date + 'T00:00:00', userTimezone);
		const endUTC = fromZonedTime(date + 'T23:59:59.999', userTimezone);

		// Update progress
		await job.updateProgress({
			current: 2,
			total: 5,
			message: 'Fetching calendar events'
		});

		// Fetch calendar events for the day
		const { data: calendarEvents, error: eventsError } = await supabase
			.from('task_calendar_events')
			.select('*')
			.eq('user_id', userId)
			.gte('event_start', startUTC.toISOString())
			.lte('event_start', endUTC.toISOString())
			.eq('sync_status', 'synced')
			.order('event_start', { ascending: true });

		if (eventsError) {
			console.error('❌ [DailySMS] Error fetching calendar events:', eventsError);
			throw eventsError;
		}

		if (!calendarEvents || calendarEvents.length === 0) {
			console.log(`📝 [DailySMS] No calendar events found for user ${userId} on ${date}`);
			return { success: true, message: 'No calendar events found' };
		}

		console.log(`📋 [DailySMS] Found ${calendarEvents.length} calendar event(s)`);

		// Update progress
		await job.updateProgress({
			current: 3,
			total: 5,
			message: `Processing ${calendarEvents.length} events`
		});

		// Initialize SMS message generator
		const smsGenerator = new SMSMessageGenerator();

		// Filter events that need SMS reminders
		const now = new Date();
		const { data: prior, error: priorError } = await supabase
			.from('scheduled_sms_messages')
			.select(
				'calendar_event_id, calendar_source_id, event_start, event_details, status, message_content, generated_via, scheduled_for'
			)
			.eq('user_id', userId)
			.eq('message_type', 'event_reminder')
			.gte('event_start', startUTC.toISOString())
			.lte('event_start', endUTC.toISOString());
		if (priorError) throw priorError;
		let scheduledCount = 0;
		let quietHoursSkipCount = 0;

		for (const event of calendarEvents) {
			// Skip if event_start is null
			if (!event.event_start) {
				console.log('⏭️ [DailySMS] Skipping event with null start time');
				continue;
			}

			const parsedEventStart = parseISO(event.event_start);
			const reminderTime = addMinutes(parsedEventStart, -leadTimeMinutes);

			// Skip if reminder time is in the past
			if (isBefore(reminderTime, now)) {
				console.log(
					`⏭️ [DailySMS] Skipping event ${event.calendar_event_id} - reminder time is in the past`
				);
				continue;
			}

			// Skip all-day events for now (Phase 2 enhancement)
			if (!event.event_start.includes('T')) {
				console.log(`⏭️ [DailySMS] Skipping all-day event ${event.calendar_event_id}`);
				continue;
			}

			// Check quiet hours (unless manually overridden)
			if (
				job.data.skipQuietHours !== true &&
				smsPrefs.quiet_hours_start &&
				smsPrefs.quiet_hours_end
			) {
				const reminderTimeInUserTz = toZonedTime(reminderTime, userTimezone);
				const reminderHour = reminderTimeInUserTz.getHours();
				const reminderMinute = reminderTimeInUserTz.getMinutes();

				const [quietStartHour, quietStartMinute] = smsPrefs.quiet_hours_start
					.split(':')
					.map(Number);
				const [quietEndHour, quietEndMinute] = smsPrefs.quiet_hours_end
					.split(':')
					.map(Number);

				const reminderMinutes = reminderHour * 60 + reminderMinute;
				const quietStartMinutes = quietStartHour * 60 + quietStartMinute;
				const quietEndMinutes = quietEndHour * 60 + quietEndMinute;

				const isInQuietHours =
					quietStartMinutes < quietEndMinutes
						? reminderMinutes >= quietStartMinutes && reminderMinutes < quietEndMinutes
						: reminderMinutes >= quietStartMinutes || reminderMinutes < quietEndMinutes;

				if (isInQuietHours) {
					console.log(
						`⏭️ [DailySMS] Skipping event ${event.calendar_event_id} - falls in quiet hours`
					);
					quietHoursSkipCount++;
					continue;
				}
			} else if (job.data.skipQuietHours) {
				console.log(
					`⚠️ [DailySMS] Quiet hours check skipped for event ${event.calendar_event_id} (manual override)`
				);
			}

			if (scheduledCount >= remaining) {
				await smsMetricsService.recordDailyLimitHit(userId).catch(console.error);
				break;
			}
			const existing = prior?.find((row) => {
				const details = row.event_details;
				const calendar =
					details && typeof details === 'object' && !Array.isArray(details)
						? details.calendar_id
						: null;
				return (
					row.calendar_event_id === event.calendar_event_id &&
					row.event_start &&
					Date.parse(row.event_start) === parsedEventStart.getTime() &&
					(!row.calendar_source_id ||
						row.calendar_source_id === event.calendar_source_id) &&
					(!calendar || calendar === event.calendar_id)
				);
			});
			if (existing && existing.status !== 'scheduled') continue;

			// Generate message using LLM (with template fallback)
			const eventTitle = event.event_title || 'Untitled Event';
			const eventStart = parseISO(event.event_start);
			const eventEnd = event.event_end ? parseISO(event.event_end) : eventStart;

			// Build event context for LLM
			const eventContext: EventContext = {
				eventId: event.calendar_event_id,
				title: eventTitle,
				startTime: eventStart,
				endTime: eventEnd,
				link: event.event_link || undefined,
				isAllDay: false, // We already filtered out all-day events
				userTimezone: userTimezone
				// Note: description, location, attendees not available in task_calendar_events
				// Will be enhanced in future when we fetch full event details
			};

			// Generate intelligent SMS message
			let generatedMessage;
			if (!existing) {
				try {
					generatedMessage = await smsGenerator.generateEventReminder(
						eventContext,
						leadTimeMinutes,
						userId
					);
				} catch (error) {
					console.error(
						`❌ [DailySMS] Error generating message for event ${event.calendar_event_id}:`,
						error
					);
					// Skip this event if message generation fails completely
					continue;
				}

				// Track LLM generation metrics (non-blocking)
				smsMetricsService
					.recordLLMGeneration(
						userId,
						generatedMessage.generatedVia,
						generatedMessage.costUsd,
						generatedMessage.metadata?.generationTimeMs
					)
					.catch((err: unknown) =>
						console.error('[DailySMS] Error tracking LLM metrics:', err)
					);
			}
			const { data: reserved, error: reserveError } = await supabase.rpc(
				'schedule_calendar_sms_once',
				{
					p_user_id: userId,
					p_event_id: event.id,
					p_skip_daily_limit: job.data.skipDailyLimit === true,
					p_reminder: {
						event_start: event.event_start,
						scheduled_for: existing?.scheduled_for ?? reminderTime.toISOString(),
						message_content: existing?.message_content ?? generatedMessage?.content,
						generated_via: existing?.generated_via ?? generatedMessage?.generatedVia,
						llm_model: generatedMessage?.model,
						generation_cost_usd: generatedMessage?.costUsd
					}
				}
			);
			if (reserveError) throw reserveError;
			if (reserved) scheduledCount++;
		}

		// Track quiet hours skips (non-blocking)
		if (quietHoursSkipCount > 0) {
			smsMetricsService
				.recordQuietHoursSkip(userId, quietHoursSkipCount)
				.catch((err: unknown) =>
					console.error('[DailySMS] Error tracking quiet hours skips:', err)
				);
		}

		if (scheduledCount)
			await smsMetricsService.recordScheduled(userId, scheduledCount).catch(console.error);

		// Update progress
		await job.updateProgress({
			current: 5,
			total: 5,
			message: 'Completed'
		});

		return {
			success: true,
			scheduled_count: scheduledCount,
			message: `Scheduled ${scheduledCount} SMS reminders`
		};
	} catch (error: unknown) {
		console.error(`❌ [DailySMS] Error processing daily SMS for user ${userId}:`, error);
		throw error;
	}
}
