// apps/web/src/routes/today/+page.server.ts
import { redirectToLogin } from '$lib/server/auth-redirects';
import { redirect, type Cookies } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getTodayFeedWithAttention } from '$lib/server/today-attention.service';
import {
	hasGoogleCalendarConnection,
	loadTodayCalendarSources
} from '$lib/server/today-calendar-sources';
import { needsOnboarding } from '$lib/server/project-visibility';
import { readChatResumeSessionId } from '$lib/utils/agent-chat-resume';
import { isAgentChatLaunch } from '$lib/utils/agent-chat-launch';

// Set when a new user arrives with a chat launch. Navigation strips the launch params with a real
// navigation, which re-runs this load without them; the cookie keeps that re-run (and any feed
// invalidation during the chat) from bouncing them to /onboarding mid-conversation.
export const _CHAT_LAUNCH_GRACE_COOKIE = 'buildos_chat_launch_grace';
const CHAT_LAUNCH_GRACE_SECONDS = 60 * 60;

// "What changed since you were here": the last Today visit, and the anchor held steady for half
// an hour so reloads and quick returns keep showing the same list. Path-scoped to /today.
export const _TODAY_LAST_VISIT_COOKIE = 'buildos_today_last_visit';
export const _TODAY_CHANGES_SINCE_COOKIE = 'buildos_today_changes_since';
const LAST_VISIT_SECONDS = 365 * 24 * 60 * 60;
const CHANGES_SINCE_SECONDS = 30 * 60;
const DEFAULT_CHANGES_WINDOW_MS = 24 * 60 * 60 * 1000;
// How long the page waits for "What changed" after everything else is ready. Past this it
// streams in on the same response instead of holding the page back.
const CHANGES_GRACE_MS = 150;

function cookieInstant(value: string | undefined): string | null {
	if (!value) return null;
	const ms = Date.parse(value);
	return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function resolveChangesSince(cookies: Cookies, now: Date): string {
	const since =
		cookieInstant(cookies.get(_TODAY_CHANGES_SINCE_COOKIE)) ??
		cookieInstant(cookies.get(_TODAY_LAST_VISIT_COOKIE)) ??
		new Date(now.getTime() - DEFAULT_CHANGES_WINDOW_MS).toISOString();
	const options = { path: '/today', httpOnly: true, sameSite: 'lax' as const };
	cookies.set(_TODAY_CHANGES_SINCE_COOKIE, since, { ...options, maxAge: CHANGES_SINCE_SECONDS });
	cookies.set(_TODAY_LAST_VISIT_COOKIE, now.toISOString(), {
		...options,
		maxAge: LAST_VISIT_SECONDS
	});
	return since;
}

/**
 * The value if it settles within `ms`, otherwise the still-pending promise (which SvelteKit then
 * streams). Boxed: an async function returning a promise would wait for it.
 */
async function settleOrStream<T>(
	promise: Promise<T>,
	ms: number
): Promise<{ settled: true; value: T } | { settled: false; pending: Promise<T> }> {
	const late = Symbol('late');
	let timer: ReturnType<typeof setTimeout> | undefined;
	const result = await Promise.race([
		promise,
		new Promise<typeof late>((resolve) => {
			timer = setTimeout(() => resolve(late), ms);
		})
	]);
	clearTimeout(timer);
	return result === late
		? { settled: false, pending: promise }
		: { settled: true, value: result as T };
}

async function ownsChatSession(
	supabase: App.Locals['supabase'],
	userId: string,
	chatId: string
): Promise<boolean> {
	const { data, error } = await supabase
		.from('chat_sessions')
		.select('id')
		.eq('id', chatId)
		.eq('user_id', userId)
		.maybeSingle();
	if (error) console.error('[Today] Failed to check the resumed chat:', error);
	return Boolean(data);
}

export const load: PageServerLoad = async ({
	locals: { safeGetSession, supabase, serverTiming },
	depends,
	url,
	cookies,
	untrack
}) => {
	depends('app:auth');
	depends('today:feed');

	const { user } = await safeGetSession();
	if (!user) {
		redirectToLogin(url);
	}

	// Don't strand a new user on an empty /today (bare-domain, logo, or bookmark). Route them
	// into the flow; the WP-0 first-run state is a backstop, but /onboarding is where the first
	// structured win is manufactured. Explore/skip users have onboarding_completed_at set, and
	// returning users who already have projects (some with the flag still null) stay here —
	// sign-in lands on /today, so they'd otherwise get onboarding on every sign-in.
	// Exception: a chat launch (`open=agent-chat` with a skill or drafted prompt, e.g. a public
	// "Try in BuildOS" link) means they came to try one specific thing. They stay here with the
	// launch params intact so Navigation opens chat with their draft (or resumes a linked chat); onboarding waits for the
	// next visit to /today. Read untracked: the launch params are one-time, so removing them must
	// not re-run this load on its own.
	const launch = untrack(() => ({
		isLaunch: isAgentChatLaunch(url.searchParams),
		resumeChatId: readChatResumeSessionId(url)
	}));
	const hadLaunchGrace = cookies.get(_CHAT_LAUNCH_GRACE_COOKIE) === '1';
	// A `?chat=` link only earns the grace when the chat is the visitor's own; any well-formed
	// UUID would otherwise skip onboarding. Skipped when the grace is already running.
	const arrivedWithLaunch =
		launch.isLaunch ||
		(!hadLaunchGrace &&
			launch.resumeChatId !== null &&
			(await ownsChatSession(supabase, user.id, launch.resumeChatId)));
	if (arrivedWithLaunch) {
		cookies.set(_CHAT_LAUNCH_GRACE_COOKIE, '1', {
			path: '/today',
			httpOnly: true,
			sameSite: 'lax',
			maxAge: CHAT_LAUNCH_GRACE_SECONDS
		});
	}
	const inLaunchGrace = arrivedWithLaunch || hadLaunchGrace;
	if (!inLaunchGrace && (await needsOnboarding(supabase, user))) {
		throw redirect(303, '/onboarding');
	}

	// Runs beside the feed; it never throws and resolves to [] with no connected calendars.
	const calendarSourcesPromise = loadTodayCalendarSources(user.id);
	// Runs beside the feed and never throws; a listed calendar already answers it.
	const calendarConnectedPromise = calendarSourcesPromise.then((sources) =>
		sources.length > 0 ? true : hasGoogleCalendarConnection(user.id)
	);

	try {
		const changesSince = resolveChangesSince(cookies, new Date());
		const { feed, attention, briefChip, changes } = await getTodayFeedWithAttention({
			supabase,
			userId: user.id,
			timezone: user.timezone,
			timing: serverTiming,
			includeBriefChip: true,
			changesSince
		});
		const changesWait = changes ? await settleOrStream(changes, CHANGES_GRACE_MS) : null;
		const activatedProjectId = url.searchParams.get('activated_project');
		return {
			user,
			feed,
			attention,
			calendarSources: await calendarSourcesPromise,
			calendarConnected: await calendarConnectedPromise,
			briefChip,
			changesSince,
			changes: !changesWait
				? null
				: changesWait.settled
					? changesWait.value
					: changesWait.pending,
			activatedProjectId: feed.projects.some((project) => project.id === activatedProjectId)
				? activatedProjectId
				: null
		};
	} catch (error) {
		console.error('[Today] Failed to load today feed:', error);
		return {
			user,
			feed: null,
			attention: null,
			calendarSources: [],
			calendarConnected: true,
			briefChip: undefined,
			changesSince: null,
			changes: null,
			activatedProjectId: null
		};
	}
};
