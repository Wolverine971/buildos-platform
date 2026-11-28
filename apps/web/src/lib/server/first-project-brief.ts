// apps/web/src/lib/server/first-project-brief.ts
/**
 * Turns the morning brief email on when someone lands their first project.
 *
 * Why: the brief switch used to sit on the third setup screen, off by default. Of 27
 * accounts that got in between May and November 2026, one scheduled a brief and none
 * received it by email, so nothing brought anyone back.
 *
 * This only ever acts on an account that has made no brief choice yet. Anyone who has
 * saved a brief schedule, or whose address is on the suppression list (unsubscribe,
 * bounce, complaint), keeps exactly what they have.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@buildos/shared-types';
import { saveNotificationPreferences } from '$lib/server/notification-preferences';

export const FIRST_BRIEF_TIME_OF_DAY = '08:00:00';

export type FirstProjectBriefState = {
	/** The brief email is on after this call. */
	emailOn: boolean;
	/** This call is what turned it on. */
	turnedOn: boolean;
	timeOfDay: string;
	timezone: string;
};

function validTimezone(value: unknown): string | null {
	if (typeof value !== 'string' || !value || value.length > 64) return null;
	try {
		new Intl.DateTimeFormat('en-US', { timeZone: value });
		return value;
	} catch {
		return null;
	}
}

export async function enableFirstProjectBriefEmail(input: {
	/** The signed-in person's own client: their preference rows are theirs to write. */
	supabase: SupabaseClient<Database>;
	/** Server-only client, used for the one read the person cannot do: email suppressions. */
	admin: SupabaseClient<Database>;
	user: { id: string; email?: string | null; timezone?: string | null };
	browserTimezone?: unknown;
}): Promise<FirstProjectBriefState> {
	const { supabase, admin, user } = input;

	const [briefResult, deliveryResult] = await Promise.all([
		supabase
			.from('user_brief_preferences')
			.select('is_active, time_of_day')
			.eq('user_id', user.id)
			.maybeSingle(),
		supabase
			.from('user_notification_preferences')
			.select('should_email_daily_brief')
			.eq('user_id', user.id)
			.maybeSingle()
	]);
	if (briefResult.error) throw briefResult.error;
	if (deliveryResult.error) throw deliveryResult.error;

	const savedTimezone = user.timezone && user.timezone !== 'UTC' ? user.timezone : null;
	const timezone = savedTimezone ?? validTimezone(input.browserTimezone) ?? 'UTC';
	const emailAlreadyOn = deliveryResult.data?.should_email_daily_brief === true;

	// A saved schedule (on or off) means they already chose. Leave it alone.
	if (briefResult.data) {
		return {
			emailOn: emailAlreadyOn && briefResult.data.is_active === true,
			turnedOn: false,
			timeOfDay: briefResult.data.time_of_day ?? FIRST_BRIEF_TIME_OF_DAY,
			timezone
		};
	}

	// Unsubscribing from brief emails outlives the preference rows.
	if (user.email) {
		const { data: suppressed, error: suppressionError } = await admin
			.from('email_suppressions')
			.select('id')
			// Any row counts: an unsubscribe, a bounce or a complaint is a no to a
			// default-on email.
			.eq('email', user.email.trim().toLowerCase())
			.limit(1);
		if (suppressionError) throw suppressionError;
		if (suppressed?.length) {
			return {
				emailOn: false,
				turnedOn: false,
				timeOfDay: FIRST_BRIEF_TIME_OF_DAY,
				timezone
			};
		}
	}

	// The scheduler reads the timezone from the account; fill it only when it is unset.
	if (!savedTimezone && timezone !== 'UTC') {
		const { error: timezoneError } = await supabase
			.from('users')
			.update({ timezone })
			.eq('id', user.id);
		if (timezoneError) throw timezoneError;
	}

	const { error: scheduleError } = await supabase.from('user_brief_preferences').insert({
		user_id: user.id,
		frequency: 'daily',
		day_of_week: null,
		time_of_day: FIRST_BRIEF_TIME_OF_DAY,
		is_active: true
	});
	if (scheduleError) throw scheduleError;

	// Also keeps the brief.completed subscription in step, which is what delivery reads.
	const saved = await saveNotificationPreferences(supabase, user.id, {
		should_email_daily_brief: true
	});

	return {
		emailOn: saved.should_email_daily_brief === true,
		turnedOn: saved.should_email_daily_brief === true,
		timeOfDay: FIRST_BRIEF_TIME_OF_DAY,
		timezone
	};
}
