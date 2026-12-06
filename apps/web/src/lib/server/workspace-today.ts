// apps/web/src/lib/server/workspace-today.ts
//
// The day, for the Today section at the top of the Workspace sidebar: schedule and tasks, who
// is waiting, today's brief, what already happened, and the connected calendars to read.
// Streamed with the Workspace page, so it never holds the project tiles back.
import type { Cookies } from '@sveltejs/kit';
import { formatInTimeZone, fromZonedTime } from 'date-fns-tz';
import { getTodayFeedWithAttention } from '$lib/server/today-attention.service';
import {
	hasGoogleCalendarConnection,
	loadTodayCalendarSources
} from '$lib/server/today-calendar-sources';
import type { WorkspaceTodayData } from '$lib/types/today';

// "Earlier" starts at the last visit, and that anchor is held steady for half an hour so
// reloads and quick returns keep showing the same list.
export const TODAY_LAST_VISIT_COOKIE = 'buildos_today_last_visit';
export const TODAY_CHANGES_SINCE_COOKIE = 'buildos_today_changes_since';
const LAST_VISIT_SECONDS = 365 * 24 * 60 * 60;
const CHANGES_SINCE_SECONDS = 30 * 60;
const DEFAULT_CHANGES_WINDOW_MS = 24 * 60 * 60 * 1000;

function cookieInstant(value: string | undefined): string | null {
	if (!value) return null;
	const ms = Date.parse(value);
	return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** Midnight that opened today in the person's timezone, as an instant. */
function startOfToday(now: Date, timezone: string | null | undefined): Date | null {
	try {
		const zone = timezone || 'UTC';
		return fromZonedTime(`${formatInTimeZone(now, zone, 'yyyy-MM-dd')}T00:00:00`, zone);
	} catch {
		return null;
	}
}

/**
 * Where "Earlier" begins: the last visit, or the start of today when that came first, so the
 * section always covers the whole day so far. Reads and renews the visit cookies, so call it
 * before the response starts.
 */
export function resolveChangesSince(cookies: Cookies, now: Date, timezone?: string | null): string {
	const anchor =
		cookieInstant(cookies.get(TODAY_CHANGES_SINCE_COOKIE)) ??
		cookieInstant(cookies.get(TODAY_LAST_VISIT_COOKIE)) ??
		new Date(now.getTime() - DEFAULT_CHANGES_WINDOW_MS).toISOString();
	const options = { path: '/projects', httpOnly: true, sameSite: 'lax' as const };
	cookies.set(TODAY_CHANGES_SINCE_COOKIE, anchor, { ...options, maxAge: CHANGES_SINCE_SECONDS });
	cookies.set(TODAY_LAST_VISIT_COOKIE, now.toISOString(), {
		...options,
		maxAge: LAST_VISIT_SECONDS
	});
	const dayStart = startOfToday(now, timezone);
	return dayStart && dayStart.getTime() < Date.parse(anchor) ? dayStart.toISOString() : anchor;
}

/** The whole day in one promise. Null when the day couldn't be read (the section says so). */
export async function loadWorkspaceToday({
	supabase,
	user,
	timing,
	changesSince
}: {
	supabase: App.Locals['supabase'];
	user: { id: string; timezone?: string | null };
	timing?: App.Locals['serverTiming'];
	/** From resolveChangesSince, called before the response started. */
	changesSince: string;
}): Promise<WorkspaceTodayData | null> {
	// Runs beside the feed; it never throws and resolves to [] with no connected calendars.
	const calendarSourcesPromise = loadTodayCalendarSources(user.id);
	// Never throws; a listed calendar already answers it.
	const calendarConnectedPromise = calendarSourcesPromise.then((sources) =>
		sources.length > 0 ? true : hasGoogleCalendarConnection(user.id)
	);
	try {
		const { feed, attention, briefChip, changes } = await getTodayFeedWithAttention({
			supabase,
			userId: user.id,
			timezone: user.timezone,
			timing,
			includeBriefChip: true,
			changesSince
		});
		return {
			feed,
			attention,
			briefChip,
			changes: changes ? await changes : null,
			changesSince,
			calendarSources: await calendarSourcesPromise,
			calendarConnected: await calendarConnectedPromise
		};
	} catch (error) {
		console.error('[Workspace] Failed to load the day:', error);
		return null;
	}
}
