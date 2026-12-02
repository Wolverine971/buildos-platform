// apps/web/src/lib/server/today-calendar-sources.ts
// The connected Google calendars Today's two-week strip reads from. Loaded with the page so
// the browser only asks Google for events when there is a calendar to ask, and already knows
// each calendar's name and colour when they arrive.
import { env as privateEnv } from '$env/dynamic/private';
import { createAdminSupabaseClient } from '$lib/supabase/admin';
import { GoogleCalendarConnectionService } from '$lib/server/google-calendar-connection.service';
import { isMultiCalendarUserAllowed } from '$lib/server/google-calendar-feature';
import type { GoogleCalendarSourceSummary } from '$lib/types/google-calendar-integration';

export type TodayCalendarSource = GoogleCalendarSourceSummary & {
	connectionLabel: string;
	emailAddress: string;
};

/** Readable calendars on active connections. Empty (never throws) when there are none. */
export async function loadTodayCalendarSources(userId: string): Promise<TodayCalendarSource[]> {
	if (!isMultiCalendarUserAllowed(userId, privateEnv)) return [];
	try {
		// Connection rows are service-only tables; the lookup is scoped to this user's id.
		const payload = await new GoogleCalendarConnectionService(
			createAdminSupabaseClient()
		).listConnections(userId);
		return payload.connections.flatMap((connection) =>
			connection.status === 'active'
				? connection.sources
						.filter((source) => source.readEnabled && !source.providerDeletedAt)
						.map((source) => ({
							...source,
							connectionLabel: connection.accountLabel,
							emailAddress: connection.emailAddress
						}))
				: []
		);
	} catch (error) {
		console.warn('[Today] Failed to list connected calendars:', error);
		return [];
	}
}

/**
 * Whether the person has any Google Calendar hooked up, old single-account grant or the newer
 * multi-account connection. Today uses it to offer "Connect Google Calendar" only to people who
 * haven't. Says true when it can't tell, so a connected person is never nagged.
 */
export async function hasGoogleCalendarConnection(userId: string): Promise<boolean> {
	try {
		// Both tables are service-only; each lookup is scoped to this user's id.
		const admin = createAdminSupabaseClient();
		const [tokens, connections] = await Promise.all([
			admin
				.from('user_calendar_tokens')
				.select('user_id', { count: 'exact', head: true })
				.eq('user_id', userId),
			admin
				.from('user_calendar_connections')
				.select('id', { count: 'exact', head: true })
				.eq('user_id', userId)
				.eq('status', 'active')
				.is('deleted_at', null)
		]);
		if ((tokens.count ?? 0) > 0 || (connections.count ?? 0) > 0) return true;
		// Nothing found, but if either lookup errored the answer is unknown: don't nag.
		return Boolean(tokens.error || connections.error);
	} catch (error) {
		console.warn('[Today] Failed to check for a calendar connection:', error);
		return true;
	}
}
